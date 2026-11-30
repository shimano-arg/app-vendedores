"""2026-11-30 — tests sl_ca_bundle (Fix P0 B2 TLS CA bundle).

Verifica la precedencia + fail-closed del helper `configure_session_verify`
que configura `session.verify` para los sync Python contra SAP Service
Layer.

El helper vive en `scripts/sl_ca_bundle.py` aislado del script productivo
`sync_sap_to_firestore.py` que tiene imports top-level de `firebase-admin`
con `sys.exit(2)` si falta. El aislamiento permite que los tests corran en
el CI `test` job con solo `requests` instalado (patron consistente con
`scripts/sl_http_helpers.py`).

Ejecutar:
  python -m pytest tests/python/test_sl_ca_bundle.py -v
  python tests/python/test_sl_ca_bundle.py            (smoke, lo que hace CI)
"""

import os
import sys
import tempfile
import unittest

import requests

# Agregar scripts/ al path para importar el helper puro.
SCRIPTS_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    'scripts',
)
sys.path.insert(0, SCRIPTS_DIR)

from sl_ca_bundle import configure_session_verify, SlCaBundleError  # noqa: E402


class ConfigureSessionVerifyTests(unittest.TestCase):
    """Tests para configure_session_verify: precedencia + fail-closed."""

    def _mk_session(self):
        """Construye una Session + logger spy."""
        session = requests.Session()
        logs = []
        return session, logs, logs.append

    # ------------------------------------------------------------------
    # T1: SL_CA_BUNDLE set + archivo existe → session.verify = <path>.
    # ------------------------------------------------------------------
    def test_T1_ca_bundle_set_and_file_exists(self):
        session, logs, log = self._mk_session()
        with tempfile.NamedTemporaryFile(suffix='.pem', delete=False) as f:
            f.write(b'-----BEGIN CERTIFICATE-----\nfake\n-----END CERTIFICATE-----\n')
            path = f.name
        try:
            configure_session_verify(session, env={'SL_CA_BUNDLE': path}, log=log)
            self.assertEqual(session.verify, path,
                             'verify debe apuntar al bundle custom')
            self.assertTrue(any('CA bundle custom' in m for m in logs),
                            f'log debe mencionar bundle custom. logs={logs}')
        finally:
            os.unlink(path)

    # ------------------------------------------------------------------
    # T2: SL_CA_BUNDLE set + archivo NO existe → SlCaBundleError
    # (fail-closed: no permitir que un typo caiga al default).
    # ------------------------------------------------------------------
    def test_T2_ca_bundle_set_but_file_missing_raises(self):
        session, _logs, log = self._mk_session()
        missing_path = '/tmp/__bundle_que_no_existe_20261130__.pem'
        # Pre-condicion: el file no debe existir.
        self.assertFalse(os.path.isfile(missing_path))
        with self.assertRaises(SlCaBundleError) as ctx:
            configure_session_verify(
                session,
                env={'SL_CA_BUNDLE': missing_path},
                log=log,
            )
        # El mensaje debe mencionar el path + ser explicito.
        self.assertIn('inexistente', str(ctx.exception).lower())
        self.assertIn(missing_path, str(ctx.exception))

    # ------------------------------------------------------------------
    # T3: SL_CA_BUNDLE NO set → verify=True por default
    # (y SL_INSECURE=true gana: verify=False con warning).
    # ------------------------------------------------------------------
    def test_T3a_default_verify_true_when_nothing_set(self):
        session, logs, log = self._mk_session()
        configure_session_verify(session, env={}, log=log)
        self.assertIs(session.verify, True,
                      'verify debe ser True (CA store del sistema) por default')
        self.assertTrue(any('default' in m for m in logs),
                        f'log debe mencionar fallback al default. logs={logs}')

    def test_T3b_sl_insecure_true_overrides_to_false(self):
        session, logs, log = self._mk_session()
        # SL_INSECURE=true debe ganar incluso si hay SL_CA_BUNDLE seteado.
        configure_session_verify(
            session,
            env={'SL_INSECURE': 'true', 'SL_CA_BUNDLE': '/tmp/ignorado.pem'},
            log=log,
        )
        self.assertIs(session.verify, False,
                      'SL_INSECURE=true debe forzar verify=False')
        self.assertTrue(any('DESHABILITADO' in m for m in logs),
                        f'log debe advertir modo inseguro. logs={logs}')

    def test_T3c_sl_insecure_false_does_not_override(self):
        """Edge case: SL_INSECURE=false explicito no debe disparar fail-open."""
        session, _logs, log = self._mk_session()
        configure_session_verify(
            session,
            env={'SL_INSECURE': 'false'},
            log=log,
        )
        self.assertIs(session.verify, True)


if __name__ == '__main__':
    # Soporta `python tests/python/test_sl_ca_bundle.py` (modo smoke CI) y
    # `python -m unittest tests/python/test_sl_ca_bundle.py`.
    unittest.main(verbosity=2)
