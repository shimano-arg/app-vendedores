"""2026-11-30 — helper TLS verify para SAP Service Layer.

Fix P0 B2 (autorizado Mariano): el workflow `sync-sap-catalog-stock.yml`
falla con `SSLError: self-signed certificate in certificate chain` contra
el server SAP SL. La CF Node productiva (`syncSapCatalogStockCF`) resuelve
lo mismo con `NODE_EXTRA_CA_CERTS=/workspace/certs/godaddy_bundle.pem`,
pero el script Python NO tiene un equivalente y cae al CA store del runner
Ubuntu, que no reconoce la cadena enviada por Tomcat de Seidor.

Este módulo agrega `SL_CA_BUNDLE` (env var opcional) con el path a un
bundle PEM: cuando está seteado, `session.verify = <path>` para que
`requests` use ese bundle en lugar del CA store del sistema. Si el path
apunta a un archivo inexistente, fail-closed con mensaje claro (NO
silently cae al default — un typo en el workflow debe doler).

Precedencia (de mayor a menor peso):
  1) SL_INSECURE=true   → verify=False (modo debug local, warning ruidoso).
  2) SL_CA_BUNDLE=<path>→ verify=<path> si el file existe, error si no.
  3) default            → verify=True (CA store del sistema).

Aislado de `sync_sap_to_firestore.py` para que los tests NO dependan de
`firebase-admin` (que el script importa top-level con sys.exit si falta).
Patrón consistente con `scripts/sl_http_helpers.py` (fix BQ 2026-11-19).
"""

from __future__ import annotations

import os
from typing import Callable, Optional

import requests
from urllib3.exceptions import InsecureRequestWarning


def _default_log(msg: str, /) -> None:
    """Default logger: imprime a stdout con flush."""
    print(msg, flush=True)


class SlCaBundleError(RuntimeError):
    """Se levanta cuando SL_CA_BUNDLE apunta a un archivo inexistente.

    Fail-closed intencional: evita que un typo en el workflow haga que el
    script silenciosamente use el CA store del sistema (que es justamente
    lo que no funciona con el cert self-signed de Seidor).
    """


def configure_session_verify(
    session: requests.Session,
    env: Optional[dict] = None,
    log: Callable[[str], None] = _default_log,
) -> None:
    """Configura `session.verify` según `SL_INSECURE` y `SL_CA_BUNDLE`.

    Args:
        session: `requests.Session` cuya property `verify` se va a setear.
        env: diccionario de env vars (default: `os.environ`). Inyectable
             para tests.
        log: logger opcional para mensajes de estado.

    Raises:
        SlCaBundleError: si `SL_CA_BUNDLE` está seteado pero el file no
        existe. Se agarra en el caller (`main`) para fail-fast con exit
        code dedicado.
    """
    e = env if env is not None else os.environ

    # 1) SL_INSECURE: última-resort debug local. Mantener como hasta ahora.
    if e.get('SL_INSECURE', '').lower() == 'true':
        session.verify = False
        requests.packages.urllib3.disable_warnings(InsecureRequestWarning)
        log('[SL] WARNING verify SSL DESHABILITADO (SL_INSECURE=true) - solo debug local')
        return

    # 2) SL_CA_BUNDLE: path a bundle PEM custom (modo productivo GHA).
    ca_bundle = e.get('SL_CA_BUNDLE', '').strip()
    if ca_bundle:
        if not os.path.isfile(ca_bundle):
            # Fail-closed: no permitir que un typo caiga silenciosamente al
            # CA store default (que es justo lo que no funciona).
            raise SlCaBundleError(
                f'SL_CA_BUNDLE apunta a archivo inexistente: {ca_bundle!r}. '
                'Verificá el path relativo al working dir del step (repo root en GHA).'
            )
        session.verify = ca_bundle
        log(f'[SL] verify SSL usando CA bundle custom: {ca_bundle}')
        return

    # 3) Default: CA store del sistema.
    session.verify = True
    log('[SL] verify SSL usando CA store del sistema (default)')
