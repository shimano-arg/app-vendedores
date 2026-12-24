"""
Pre-send validator - A07 milestone report inputs (2026-11-30)
==============================================================

Script standalone que valida los inputs del workflow ANTES de llamar a
`send_milestone_report.py`. Se corre como primer step del job para fallar
rapido con mensaje claro cuando un input esta mal formado o contiene
contenido peligroso.

Diferencia con `send_milestone_report.py`:
  - NO envia mail.
  - NO requiere GMAIL_APP_PASSWORD.
  - NO imprime resumen ni metadata sensible; solo "OK" o "FAIL <motivo>".
  - Exit 0 si todo valida; exit 2 si algo falla.

Lee las mismas env vars que el script de envio, llamando a los validadores
exportados por `send_milestone_report`. Esto garantiza que ambas rutas usan
exactamente la misma logica de validacion (DRY).
"""
from __future__ import annotations

import os
import sys

# Import del modulo hermano. En CI, el cwd es la raiz del repo y lanzamos
# con `python scripts/governance/validate_milestone_inputs.py`, asi que el
# sys.path incluye la raiz. Importamos usando path explicito para no
# depender de que `scripts/governance/__init__.py` exista.
_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import send_milestone_report as smr  # noqa: E402


def main() -> int:
    hito_id = os.environ.get("HITO_ID", "").strip()
    estado = os.environ.get("ESTADO", "").strip()
    nombre = os.environ.get("NOMBRE", "").strip()
    resumen = os.environ.get("RESUMEN", "")
    revision = os.environ.get("REVISION", "").strip()
    manifest_sha = os.environ.get("MANIFEST_SHA", "").strip()
    mail_to_raw = os.environ.get("MAIL_TO", "").strip()

    smr.validate_safe_id(hito_id, "hito_id", smr.MAX_HITO_ID_CHARS)
    smr.validate_estado(estado)
    smr.validate_nombre(nombre)
    smr.validate_resumen(resumen)
    smr.validate_safe_id(revision, "revision", smr.MAX_REVISION_CHARS)
    smr.validate_manifest_sha(manifest_sha)
    recipients = smr.validate_recipients(mail_to_raw)

    # Log minimo - solo confirmacion. No imprimimos el resumen ni los
    # destinatarios individuales para no exponerlos en logs publicos.
    print(
        f"[validate] OK hito_id={hito_id} revision={revision} "
        f"estado={estado} recipients_count={len(recipients)}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
