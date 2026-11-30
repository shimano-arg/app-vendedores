"""
Milestone Report - Persistent Idempotency Store (2026-11-30)
=============================================================

Modulo de idempotencia persistente para `send_milestone_report.py`.

Problema
--------
El workflow A07 corre en GitHub Actions runners efimeros. Sin un store
persistente, dos invocaciones del workflow con los mismos inputs
(hito_id + revision + resumen) enviarian el mail dos veces. La `concurrency`
group del workflow solo bloquea ejecuciones SIMULTANEAS, no secuenciales
(dobles click, retries humanos, auto-dispatch).

Diseno
------
Usamos un "marker file" simple: un archivo JSON con el hash de idempotencia
como nombre. Si existe y es reciente (<24h por default), skip. Si no existe,
seguimos adelante y lo escribimos post-envio OK.

El marker file se persiste via `actions/cache` de GitHub Actions. El cache
key se deriva del hash de idempotencia + bucket de fecha (UTC) para que
re-envios en dias distintos no se pisen.

**Por que NO Firestore**: los deploy credentials de Firestore (secret
FIREBASE_SERVICE_ACCOUNT) son de PROD. Escribir markers de idempotencia a
una coleccion de prod es un acoplamiento innecesario que viola la restriccion
"NO conectar a datos reales" (R8). GitHub Actions cache es nativo,
persistente entre runs, con TTL automatico (7 dias de inactividad), y no
requiere credenciales extra.

**Por que NO GH artifacts**: artifacts no persisten entre runs sin setup
custom; son outputs por-run con TTL de 90 dias pero no indexables por key.
El cache SI es indexable por key.

Modos de operacion
------------------
1. CHECK: dado `marker_path`, chequear si existe. Si existe y es reciente,
   retornar `True` (skip). Si no existe o expiro, retornar `False`.
2. WRITE: post-envio OK, escribir marker JSON con metadata. Se persiste
   via `actions/cache/save` a cache key determinista.

Thread safety
-------------
El modulo es puramente file-based. Lectura y escritura son atomicas via
`os.replace()`. No se soporta concurrencia a nivel de proceso (el workflow
`concurrency` del workflow garantiza unicidad); dos procesos no deberian
escribir al mismo marker simultaneamente.

Exit codes
----------
- 0 OK.
- 2 marker corrupto (JSON invalido).
- 3 TTL expirado -> trata como no-marker (equivalente a OK pero log distinto).

Uso desde el workflow
---------------------
    # Compute key
    python scripts/governance/milestone_idempotency.py compute-key \
        --hito-id H1 --revision r1 --resumen-env RESUMEN

    # Check (post-cache-restore)
    python scripts/governance/milestone_idempotency.py check \
        --marker-path "$RUNNER_TEMP/marker.json" --ttl-hours 24

    # Write (post-send OK)
    python scripts/governance/milestone_idempotency.py write \
        --marker-path "$RUNNER_TEMP/marker.json" \
        --hito-id H1 --revision r1 --resumen-env RESUMEN
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path


# Pass-through to send_milestone_report.compute_idempotency_hash for DRY.
# Importamos lazy porque este modulo puede correrse standalone en el workflow.
def _import_smr():
    here = os.path.dirname(os.path.abspath(__file__))
    if here not in sys.path:
        sys.path.insert(0, here)
    import send_milestone_report as smr  # noqa: E402

    return smr


DEFAULT_TTL_HOURS = 24
DEFAULT_DATE_BUCKET_HOURS = 24  # 1 day bucket for cache key rotation.


def compute_cache_key(
    hito_id: str,
    revision: str,
    resumen: str,
    date_bucket_hours: int = DEFAULT_DATE_BUCKET_HOURS,
    now: datetime | None = None,
) -> str:
    """Compute a deterministic GitHub Actions cache key.

    Args:
        hito_id: Identificador del hito (validado por send_milestone_report).
        revision: Revision (validado).
        resumen: Resumen completo (texto libre sanitizado).
        date_bucket_hours: Granularidad del bucket de fecha. Cache key cambia
            cada N horas. Default 24h = una key por dia UTC.
        now: Override para testing. Default: datetime.now(tz=utc).

    Returns:
        String con formato `milestone-<16hex>-<YYYYMMDD>` seguro para cache key
        (GitHub Actions cache keys solo aceptan [A-Za-z0-9._/-]).
    """
    smr = _import_smr()
    idem_hash = smr.compute_idempotency_hash(hito_id, revision, resumen)
    # Tomamos los primeros 16 chars del SHA-256: suficiente para idempotencia
    # por-dia (colision probabilistic esperable ~1 cada 2^32 entries en el
    # mismo dia, lo cual es 4B envios: imposible en practica).
    short_hash = idem_hash[:16]
    now = now or datetime.now(timezone.utc)
    # Bucket: si date_bucket_hours=24, colapsa a YYYYMMDD. Si 1, YYYYMMDDHH.
    if date_bucket_hours <= 0:
        raise ValueError("date_bucket_hours must be positive")
    if date_bucket_hours >= 24:
        date_bucket = now.strftime("%Y%m%d")
    else:
        # Round hours down to nearest bucket boundary.
        rounded_hour = (now.hour // date_bucket_hours) * date_bucket_hours
        date_bucket = now.strftime("%Y%m%d") + f"{rounded_hour:02d}"
    return f"milestone-{short_hash}-{date_bucket}"


def check_marker(
    marker_path: str | os.PathLike[str],
    ttl_hours: int = DEFAULT_TTL_HOURS,
    now: datetime | None = None,
) -> tuple[bool, str]:
    """Check if a valid, non-expired marker exists.

    Returns:
        (skip, reason) tuple.
        skip=True  -> envio YA realizado en ventana TTL, no reenviar.
        skip=False -> no marker o expirado, proceder con envio.
        reason es string para logging.
    """
    path = Path(marker_path)
    if not path.exists():
        return False, "no_marker"
    try:
        raw = path.read_text(encoding="utf-8")
        data = json.loads(raw)
    except (OSError, json.JSONDecodeError) as exc:
        return False, f"marker_corrupt:{type(exc).__name__}"
    sent_at_raw = data.get("sent_at_iso")
    if not sent_at_raw:
        return False, "marker_no_sent_at"
    try:
        # Admite ISO con "Z" o con offset.
        sent_at = datetime.fromisoformat(sent_at_raw.replace("Z", "+00:00"))
    except ValueError:
        return False, "marker_bad_iso"
    if sent_at.tzinfo is None:
        sent_at = sent_at.replace(tzinfo=timezone.utc)
    now = now or datetime.now(timezone.utc)
    if ttl_hours <= 0:
        raise ValueError("ttl_hours must be positive")
    if now - sent_at > timedelta(hours=ttl_hours):
        return False, "marker_expired"
    return True, f"marker_hit_age_h={int((now - sent_at).total_seconds() // 3600)}"


def write_marker(
    marker_path: str | os.PathLike[str],
    hito_id: str,
    revision: str,
    resumen: str,
    recipients_count: int,
    sent_at: datetime | None = None,
) -> None:
    """Write (atomically) a marker file post-envio OK.

    El marker NO contiene el resumen completo (podria ser sensible); solo
    metadata + hash de idempotencia.
    """
    smr = _import_smr()
    idem_hash = smr.compute_idempotency_hash(hito_id, revision, resumen)
    sent_at = sent_at or datetime.now(timezone.utc)
    path = Path(marker_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "hito_id": hito_id,
        "revision": revision,
        "idempotency_hash": idem_hash,
        "sent_at_iso": sent_at.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "recipients_count": recipients_count,
        "schema_version": 1,
    }
    # Atomic write: write to tempfile, then os.replace.
    fd, tmp_path = tempfile.mkstemp(
        prefix=".marker-", suffix=".json.tmp", dir=str(path.parent)
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2, ensure_ascii=False)
        os.replace(tmp_path, path)
    except Exception:
        # Cleanup tmpfile if replace failed.
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def cmd_compute_key(args: argparse.Namespace) -> int:
    resumen = _resolve_resumen(args)
    key = compute_cache_key(
        hito_id=args.hito_id,
        revision=args.revision,
        resumen=resumen,
        date_bucket_hours=args.date_bucket_hours,
    )
    print(key)
    return 0


def cmd_check(args: argparse.Namespace) -> int:
    skip, reason = check_marker(
        marker_path=args.marker_path,
        ttl_hours=args.ttl_hours,
    )
    # Output machine-readable + human reason.
    print(f"skip={str(skip).lower()} reason={reason}")
    # Exit code: 0 = proceed (no skip), 42 = skip (marker hit).
    # Usamos 42 para que el workflow pueda diferenciar skip-por-idempotencia
    # de un error real (exit 2/3/4).
    return 42 if skip else 0


def cmd_write(args: argparse.Namespace) -> int:
    resumen = _resolve_resumen(args)
    write_marker(
        marker_path=args.marker_path,
        hito_id=args.hito_id,
        revision=args.revision,
        resumen=resumen,
        recipients_count=args.recipients_count,
    )
    print(f"marker_written:{args.marker_path}")
    return 0


def _resolve_resumen(args: argparse.Namespace) -> str:
    """Toma --resumen directo, o --resumen-env <VAR>."""
    if args.resumen is not None:
        return args.resumen
    if args.resumen_env:
        val = os.environ.get(args.resumen_env, "")
        if not val:
            print(
                f"[idempotency][error] env var {args.resumen_env} vacia",
                file=sys.stderr,
            )
            sys.exit(2)
        return val
    print(
        "[idempotency][error] debe pasar --resumen o --resumen-env",
        file=sys.stderr,
    )
    sys.exit(2)
    return ""  # unreachable


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="milestone_idempotency",
        description="Persistent idempotency store for milestone reports.",
    )
    sub = p.add_subparsers(dest="cmd", required=True)

    pck = sub.add_parser("compute-key", help="Compute a GH Actions cache key.")
    pck.add_argument("--hito-id", required=True)
    pck.add_argument("--revision", required=True)
    pck.add_argument("--resumen", default=None, help="Resumen literal.")
    pck.add_argument(
        "--resumen-env",
        default=None,
        help="Nombre de env var con el resumen (evita pasar texto largo por CLI).",
    )
    pck.add_argument(
        "--date-bucket-hours",
        type=int,
        default=DEFAULT_DATE_BUCKET_HOURS,
        help="Bucket size for date rotation (default 24h).",
    )
    pck.set_defaults(func=cmd_compute_key)

    pch = sub.add_parser("check", help="Check marker existence/validity.")
    pch.add_argument("--marker-path", required=True)
    pch.add_argument("--ttl-hours", type=int, default=DEFAULT_TTL_HOURS)
    pch.set_defaults(func=cmd_check)

    pwr = sub.add_parser("write", help="Write marker post-send OK.")
    pwr.add_argument("--marker-path", required=True)
    pwr.add_argument("--hito-id", required=True)
    pwr.add_argument("--revision", required=True)
    pwr.add_argument("--resumen", default=None)
    pwr.add_argument("--resumen-env", default=None)
    pwr.add_argument("--recipients-count", type=int, default=0)
    pwr.set_defaults(func=cmd_write)

    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())
