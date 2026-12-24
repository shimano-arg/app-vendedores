"""
Send Milestone Report — A07 (2026-11-30)
=========================================

Workflow: .github/workflows/send-milestone-report.yml
Runbook : docs/runbooks/A07_milestone_reports.md

Envía un informe de hito al/los destinatario(s) autorizado(s). Usado por el
proceso de gobierno `MODERNIZACION_MASTER` para reportar hitos (PREPARADO,
BLOQUEADO, CERRADO, PARCIAL, FAILED) con contenido sanitizado pegado en los
inputs del `workflow_dispatch`.

Restricciones de diseño (autorización Mariano §3, 2026-11-30):
  - GitHub Actions NO tiene acceso a rutas locales con documentación privada.
    Este script NO lee archivos locales — toma todo el contenido vía env vars.
  - Destinatarios HARDCODED en el workflow (no input arbitrario). Este script
    valida explícitamente que MAIL_TO esté dentro de la whitelist autorizada.
  - El `resumen` del hito se valida contra una lista mínima defensiva de
    patrones sospechosos para mitigar inyección de comandos / spoofing.
  - El cuerpo del mail nunca se imprime completo en logs; solo metadata +
    hash del contenido para idempotencia / detección de duplicados.
  - `GMAIL_APP_PASSWORD` nunca se imprime (ni siquiera parcial).

Variables de entorno:
    GMAIL_APP_PASSWORD         App password de bot.shimano.pesca@gmail.com.
    MAIL_FROM                  bot.shimano.pesca@gmail.com (default).
    MAIL_TO                    CSV de destinatarios ya resueltos por el workflow
                               a partir del input `destinatario_tipo`.
    HITO_ID                    string [A-Za-z0-9._-]+, ej "H1-F0".
    ESTADO                     PREPARADO | BLOQUEADO | CERRADO | PARCIAL | FAILED.
    NOMBRE                     string corto descriptivo.
    RESUMEN                    texto libre sanitizado, max 8000 chars.
    REVISION                   string [A-Za-z0-9._-]+, ej "r1".
    MANIFEST_SHA               (opcional) SHA-256 del paquete de evidencia.
    DRY_RUN                    (opcional) "true" para saltar el envío real.

Exit codes:
    0  OK (envío realizado o dry-run limpio).
    2  Input inválido / falló validación anti-inyección.
    3  Secret ausente (GMAIL_APP_PASSWORD vacío).
    4  Error SMTP al enviar.
"""
from __future__ import annotations

import hashlib
import os
import smtplib
import sys
from datetime import datetime, timezone
from email.message import EmailMessage

# ---------------------------------------------------------------------------
# Constantes y whitelists.
# ---------------------------------------------------------------------------
# Whitelist DURA — cualquier destinatario fuera de aquí se rechaza. El workflow
# resuelve `destinatario_tipo` → MAIL_TO; este script valida que sólo salgan
# estos dos valores (o combinación con coma).
ALLOWED_RECIPIENTS = {
    "mariano.erbino@shimano.com.ar",
    "erbinomariano@gmail.com",
}

ALLOWED_ESTADOS = {"PREPARADO", "BLOQUEADO", "CERRADO", "PARCIAL", "FAILED"}

MAX_RESUMEN_CHARS = 8000
MAX_NOMBRE_CHARS = 200
MAX_HITO_ID_CHARS = 64
MAX_REVISION_CHARS = 16
MAX_MANIFEST_SHA_CHARS = 64

# Validador para hito_id / revision: sólo chars seguros, sin espacios.
_SAFE_ID_CHARS = set(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-"
)

# Patrones mínimos defensivos para inyección. No es un WAF; es un filtro de
# "primera línea" para detectar contenido evidentemente malicioso en los
# inputs del workflow. El resumen va en el body del mail (texto plano), así
# que el riesgo real es bajo — pero bloqueamos lo obvio por si alguien
# intenta usar el canal como vector para exfil o command-eval downstream.
_INJECTION_PATTERNS = (
    "rm -rf",
    "$(curl",
    "$(wget",
    "`curl ",
    "`wget ",
    "<script",
    "</script",
    "javascript:",
    "data:text/html",
    "file:///",
    "/etc/passwd",
    "/etc/shadow",
    "ssh-rsa ",
    "BEGIN RSA PRIVATE KEY",
    "BEGIN OPENSSH PRIVATE KEY",
    "AKIA",  # AWS access key prefix
    "ghp_",  # GitHub PAT prefix
    "AIza",  # Google API key prefix
    "xoxb-",  # Slack bot token prefix
    "xoxp-",  # Slack user token prefix
)


# ---------------------------------------------------------------------------
# Helpers.
# ---------------------------------------------------------------------------
def log(msg: str) -> None:
    """Imprime log sin exponer secretos ni contenido sensible."""
    print(f"[milestone] {msg}", flush=True)


def die(code: int, msg: str) -> "None":
    """Imprime un error y termina con el exit code dado."""
    print(f"[milestone][error] {msg}", flush=True, file=sys.stderr)
    sys.exit(code)


def _envbool(name: str) -> bool:
    return (os.environ.get(name, "") or "").strip().lower() in ("1", "true", "yes", "on")


# ---------------------------------------------------------------------------
# Validadores — exportados para tests.
# ---------------------------------------------------------------------------
def validate_safe_id(value: str, field: str, max_len: int) -> None:
    """Falla si `value` contiene chars fuera de [A-Za-z0-9._-] o excede max_len."""
    if not value:
        die(2, f"{field} vacio")
    if len(value) > max_len:
        die(2, f"{field} excede {max_len} chars (len={len(value)})")
    for ch in value:
        if ch not in _SAFE_ID_CHARS:
            die(2, f"{field} contiene char invalido: {ch!r}")


def validate_estado(value: str) -> None:
    if value not in ALLOWED_ESTADOS:
        die(
            2,
            f"estado invalido: {value!r}. Permitidos: {sorted(ALLOWED_ESTADOS)}",
        )


def validate_nombre(value: str) -> None:
    if not value or not value.strip():
        die(2, "nombre vacio")
    if len(value) > MAX_NOMBRE_CHARS:
        die(2, f"nombre excede {MAX_NOMBRE_CHARS} chars (len={len(value)})")
    _scan_injection(value, "nombre")


def validate_resumen(value: str) -> None:
    if value is None:
        die(2, "resumen None")
    if not value.strip():
        die(2, "resumen vacio")
    if len(value) > MAX_RESUMEN_CHARS:
        die(2, f"resumen excede {MAX_RESUMEN_CHARS} chars (len={len(value)})")
    _scan_injection(value, "resumen")


def validate_manifest_sha(value: str) -> None:
    """Opcional. Si viene, debe ser hex 64 chars (SHA-256)."""
    if not value:
        return  # opcional
    if len(value) != 64:
        die(2, f"manifest_sha debe ser 64 chars hex (len={len(value)})")
    hex_chars = set("0123456789abcdefABCDEF")
    for ch in value:
        if ch not in hex_chars:
            die(2, f"manifest_sha contiene char no-hex: {ch!r}")


def validate_recipients(mail_to_raw: str) -> list:
    """Parsea CSV y chequea que cada destinatario esté en ALLOWED_RECIPIENTS."""
    if not mail_to_raw or not mail_to_raw.strip():
        die(2, "MAIL_TO vacio")
    recipients = [r.strip() for r in mail_to_raw.split(",") if r.strip()]
    if not recipients:
        die(2, "MAIL_TO parseado a lista vacia")
    for r in recipients:
        if r not in ALLOWED_RECIPIENTS:
            die(
                2,
                f"destinatario no autorizado: {r!r}. "
                f"Permitidos: {sorted(ALLOWED_RECIPIENTS)}",
            )
    return recipients


def _scan_injection(value: str, field: str) -> None:
    """Busca patrones sospechosos en `value`. Falla si encuentra uno."""
    lower = value.lower()
    for pat in _INJECTION_PATTERNS:
        if pat.lower() in lower:
            # NO imprimir el match completo - solo el patron detectado,
            # suficiente para debuggear sin exfiltrar el payload atacante
            # en logs publicos.
            die(2, f"{field} contiene patron sospechoso bloqueado: {pat!r}")


# ---------------------------------------------------------------------------
# Hashing para idempotencia / tracking.
# ---------------------------------------------------------------------------
def compute_idempotency_hash(
    hito_id: str, revision: str, resumen: str
) -> str:
    """SHA-256 estable sobre la tripleta (hito_id, revision, resumen)."""
    h = hashlib.sha256()
    h.update(hito_id.encode("utf-8"))
    h.update(b"|")
    h.update(revision.encode("utf-8"))
    h.update(b"|")
    h.update(resumen.encode("utf-8"))
    return h.hexdigest()


# ---------------------------------------------------------------------------
# Construccion del mail.
# ---------------------------------------------------------------------------
def build_subject(hito_id: str, estado: str, nombre: str, revision: str) -> str:
    # Asunto corto + estructurado para filtrar en el cliente.
    return f"[Milestone][{estado}] {hito_id} ({revision}) - {nombre}"


def build_body(
    hito_id: str,
    estado: str,
    nombre: str,
    resumen: str,
    revision: str,
    manifest_sha: str,
    idempotency_hash: str,
    sent_at: str,
) -> str:
    """Compone el body de texto plano. NO hay HTML - reduce superficie XSS en
    clientes y mantiene legibilidad en terminal/CLI."""
    manifest_line = (
        f"Manifest SHA-256: {manifest_sha}\n" if manifest_sha else "Manifest SHA-256: (no provisto)\n"
    )
    header = (
        f"Hito     : {hito_id}\n"
        f"Revision : {revision}\n"
        f"Estado   : {estado}\n"
        f"Nombre   : {nombre}\n"
        f"Enviado  : {sent_at}\n"
        f"{manifest_line}"
        f"Idempotency: {idempotency_hash}\n"
    )
    divider = "\n" + ("-" * 60) + "\n"
    footer = (
        divider
        + "Este correo fue generado automaticamente por\n"
        + "`.github/workflows/send-milestone-report.yml`.\n"
        + "Canal A07 - Informe de hitos sanitizado.\n"
        + "Runbook: docs/runbooks/A07_milestone_reports.md\n"
    )
    return header + divider + resumen.rstrip() + footer


# ---------------------------------------------------------------------------
# Envio.
# ---------------------------------------------------------------------------
def send_via_smtp(
    mail_from: str,
    recipients: list,
    subject: str,
    body: str,
    password: str,
) -> None:
    """Envia via smtp.gmail.com:465 (SSL). Patron reutilizado de
    `scripts/send_rendiciones_email.py`."""
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = mail_from
    msg["To"] = ", ".join(recipients)
    msg.set_content(body)

    try:
        with smtplib.SMTP_SSL("smtp.gmail.com", 465) as srv:
            srv.login(mail_from, password)
            srv.send_message(msg)
    except Exception as exc:  # smtplib.SMTPException y conexion
        die(4, f"SMTP error: {type(exc).__name__}: {exc}")


# ---------------------------------------------------------------------------
# Main.
# ---------------------------------------------------------------------------
def main() -> int:
    mail_from = os.environ.get("MAIL_FROM", "bot.shimano.pesca@gmail.com").strip()
    mail_to_raw = os.environ.get("MAIL_TO", "").strip()
    password = os.environ.get("GMAIL_APP_PASSWORD", "")

    hito_id = os.environ.get("HITO_ID", "").strip()
    estado = os.environ.get("ESTADO", "").strip()
    nombre = os.environ.get("NOMBRE", "").strip()
    resumen = os.environ.get("RESUMEN", "")
    revision = os.environ.get("REVISION", "").strip()
    manifest_sha = os.environ.get("MANIFEST_SHA", "").strip()
    dry_run = _envbool("DRY_RUN")

    # --- Validaciones ------------------------------------------------------
    validate_safe_id(hito_id, "hito_id", MAX_HITO_ID_CHARS)
    validate_estado(estado)
    validate_nombre(nombre)
    validate_resumen(resumen)
    validate_safe_id(revision, "revision", MAX_REVISION_CHARS)
    validate_manifest_sha(manifest_sha)
    recipients = validate_recipients(mail_to_raw)

    # --- Metadatos para log + mail ----------------------------------------
    idem_hash = compute_idempotency_hash(hito_id, revision, resumen)
    sent_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    subject = build_subject(hito_id, estado, nombre, revision)
    body = build_body(
        hito_id=hito_id,
        estado=estado,
        nombre=nombre,
        resumen=resumen,
        revision=revision,
        manifest_sha=manifest_sha,
        idempotency_hash=idem_hash,
        sent_at=sent_at,
    )

    # Log sanitizado - sin resumen, sin password. Solo metadata.
    log(f"hito_id={hito_id} revision={revision} estado={estado} dry_run={dry_run}")
    log(f"recipients_count={len(recipients)} subject_len={len(subject)} body_len={len(body)}")
    log(f"idempotency_hash={idem_hash}")
    if manifest_sha:
        log(f"manifest_sha={manifest_sha}")

    if dry_run:
        log("DRY_RUN=true -> no se envia mail. OK.")
        return 0

    # Chequeo tardio del secret: permite dry-run sin secret cargado.
    if not password:
        die(3, "GMAIL_APP_PASSWORD vacio. Setear secret en GitHub Actions.")

    send_via_smtp(
        mail_from=mail_from,
        recipients=recipients,
        subject=subject,
        body=body,
        password=password,
    )
    log(f"OK - mail enviado a {len(recipients)} destinatario(s).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
