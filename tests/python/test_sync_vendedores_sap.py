"""Tests de la carga de vendedores de SAP (etapa 3 de la normalización).

Lo que importa: si SAP o BigQuery fallan en este paso, el sync no se corta,
aunque sl_fetch_all y la carga salgan con sys.exit.

Correr con:
  python tests/python/test_sync_vendedores_sap.py
"""
import os
import sys
import unittest
from unittest import mock

SCRIPTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts')
sys.path.insert(0, SCRIPTS)

# El script las importa al cargar; acá no se usan de verdad.
for nombre in ('requests', 'urllib3', 'urllib3.exceptions', 'google', 'google.cloud',
               'google.oauth2', 'firebase_admin'):
    sys.modules.setdefault(nombre, mock.MagicMock())

import sync_sap_to_bigquery as sync  # noqa: E402

TS = '2026-01-01T00:00:00Z'


class VendedoresSap(unittest.TestCase):
    def correr(self, filas=None, falla_sap=None, falla_bq=None):
        with mock.patch.object(sync, 'sl_fetch_all', return_value=filas, side_effect=falla_sap), \
             mock.patch.object(sync, '_load_to_bq_with_schema', side_effect=falla_bq) as carga, \
             mock.patch.object(sync, 'log') as log:
            sync.sync_vendedores_sap({}, None, None, TS)
        return carga, log

    def test_solo_codigo_nombre_y_activo(self):
        fila = sync.flatten_sales_person(
            {'SalesEmployeeCode': 7, 'SalesEmployeeName': ' Vendedor Uno ', 'Active': 'tYES',
             'Mobile': 'no va'}, TS)
        self.assertEqual(fila, {'sales_person_code': 7, 'sales_person_name': 'Vendedor Uno',
                                'active': 'tYES', '_sync_timestamp': TS})

    def test_nombre_vacio_queda_nulo(self):
        self.assertIsNone(sync.flatten_sales_person({'SalesEmployeeName': ' '}, TS)['sales_person_name'])

    def test_carga_en_su_tabla(self):
        carga, _ = self.correr(filas=[{'SalesEmployeeCode': 1, 'SalesEmployeeName': 'A'}])
        self.assertTrue(carga.call_args.args[1].endswith('.sap_sales_persons_raw'))
        self.assertEqual(len(carga.call_args.args[2]), 1)
        # Con 0 filas no se vacía: queda la copia anterior.
        self.assertNotIn('truncate_on_empty', carga.call_args.kwargs)

    def test_error_http_de_sap_no_corta_el_sync(self):
        carga, log = self.correr(falla_sap=SystemExit(4))
        carga.assert_not_called()
        self.assertIn('no bloqueante', log.call_args.args[0])

    def test_error_de_bigquery_no_corta_el_sync(self):
        _, log = self.correr(filas=[{'SalesEmployeeCode': 1}], falla_bq=SystemExit(5))
        self.assertIn('no bloqueante', log.call_args.args[0])


if __name__ == '__main__':
    unittest.main()
