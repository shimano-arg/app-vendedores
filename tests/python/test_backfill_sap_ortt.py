"""2026-12-14: el sync de cotizaciones usa el CA bundle y no termina en verde vacio.

Stubs de google.cloud / sync_sap_to_bigquery / script_guard: el CI `test` corre
con solo `requests` instalado.

Ejecutar: python tests/python/test_backfill_sap_ortt.py
"""

import importlib.util
import os
import sys
import types
import unittest
from unittest import mock

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPTS = os.path.join(REPO, 'scripts')
BUNDLE = os.path.join(REPO, 'functions', 'certs', 'godaddy_bundle.pem')


def _load():
    bq = types.ModuleType('google.cloud.bigquery')
    bq.SchemaField = lambda *a, **k: (a, k)
    client = mock.MagicMock()
    client.query.return_value.result.return_value = [mock.MagicMock()]
    bq.Client = lambda **k: client
    cloud = types.ModuleType('google.cloud')
    cloud.bigquery = bq
    sa = types.ModuleType('google.oauth2.service_account')
    sa.Credentials = mock.MagicMock()
    oauth2 = types.ModuleType('google.oauth2')
    oauth2.service_account = sa
    google = types.ModuleType('google')
    google.cloud, google.oauth2 = cloud, oauth2
    sync = types.ModuleType('sync_sap_to_bigquery')
    sync.BQ_DATASET, sync.BQ_LOCATION = 'shimano_app', 'southamerica-east1'
    sync.get_sl_config = lambda db: {'url': 'https://sap.invalid'}
    sync.init_firestore = lambda sa_data: None
    sync.log = lambda m: None
    sync.parse_sa_json = lambda: {}
    sync.sl_login = mock.MagicMock()
    guard_mod = types.ModuleType('_lib.script_guard')
    guard_mod.guard = lambda argv=None, requires_write=True: types.SimpleNamespace(
        project='proyecto-test', apply=True, rest=[])
    lib = types.ModuleType('_lib')
    lib.script_guard = guard_mod
    stubs = {
        'google': google, 'google.cloud': cloud, 'google.cloud.bigquery': bq,
        'google.oauth2': oauth2, 'google.oauth2.service_account': sa,
        'sync_sap_to_bigquery': sync, '_lib': lib, '_lib.script_guard': guard_mod,
    }
    spec = importlib.util.spec_from_file_location(
        'backfill_sap_ortt_test', os.path.join(SCRIPTS, 'backfill_sap_ortt.py'))
    mod = importlib.util.module_from_spec(spec)
    with mock.patch.dict(sys.modules, stubs), mock.patch.object(sys, 'path', [SCRIPTS] + sys.path):
        spec.loader.exec_module(mod)
    return mod, stubs


class BackfillOrttTests(unittest.TestCase):
    def _run(self, rows, bundle):
        mod, stubs = _load()
        with mock.patch.dict(sys.modules, stubs), \
                mock.patch.dict(os.environ, {'SL_CA_BUNDLE': bundle, 'SL_INSECURE': ''}), \
                mock.patch.object(mod, 'list_currencies', return_value=['USD', 'EUR']), \
                mock.patch.object(mod, 'fetch_ortt_via_bob', return_value=rows), \
                mock.patch.object(mod, 'write_to_bq') as write:
            code = 0
            try:
                mod.main([])
            except SystemExit as e:
                code = e.code
        return code, mod.sl_login, write

    def test_T1_login_usa_el_bundle(self):
        code, login, write = self._run([{'moneda': 'USD', 'fecha': '2026-12-14', 'tasa': 1.0}], BUNDLE)
        self.assertEqual(code, 0)
        self.assertEqual(login.call_args[0][1].verify, BUNDLE)
        write.assert_called_once()

    def test_T2_bundle_inexistente_falla_antes_del_login(self):
        code, login, write = self._run([], '/no/existe.pem')
        self.assertEqual(code, 8)
        login.assert_not_called()
        write.assert_not_called()

    def test_T3_sin_cotizaciones_usd_falla_y_no_escribe(self):
        for rows in ([], [{'moneda': 'EUR', 'fecha': '2026-12-14', 'tasa': 1.0}]):
            code, _login, write = self._run(rows, BUNDLE)
            self.assertEqual(code, 17)
            write.assert_not_called()

    def test_T4_workflows_pasan_el_bundle(self):
        for wf in ('sync-sap-ortt-daily.yml', 'backfill-sap-ortt.yml'):
            with open(os.path.join(REPO, '.github', 'workflows', wf), encoding='utf-8') as f:
                self.assertIn('SL_CA_BUNDLE: functions/certs/godaddy_bundle.pem', f.read(), wf)


if __name__ == '__main__':
    unittest.main(verbosity=2)
