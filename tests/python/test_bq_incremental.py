"""Tests del modo "novedades" de sync_sap_to_bigquery.py.

Correr con:
  python tests/python/test_bq_incremental.py
"""
import ast
import os
import re
import sys
import unittest
from datetime import datetime, timezone

SCRIPTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts')
sys.path.insert(0, SCRIPTS)

import bq_incremental as inc  # noqa: E402

AHORA = datetime(2026, 1, 8, 1, 0, tzinfo=timezone.utc)  # 7/1 22:00 en Argentina


class FakeSap:
    """Responde los filtros del módulo sobre una lista de documentos."""

    def __init__(self, docs):
        self.docs = docs
        self.filtros = []

    def traer(self, filtro):
        self.filtros.append(filtro)
        ids = [int(n) for n in re.findall(r'DocEntry eq (\d+)', filtro)]
        if ids:
            return [d for d in self.docs if d['DocEntry'] in ids]
        desde = re.search(r"UpdateDate ge '([\d-]+)'", filtro).group(1)
        return [d for d in self.docs if d['UpdateDate'] >= desde or d['Estado'] == 'abierto']


def doc(n, fecha, estado='cerrado'):
    return {'DocEntry': n, 'UpdateDate': fecha, 'Estado': estado}


class TraerDocumentos(unittest.TestCase):
    def test_trae_modificados_abiertos_y_recien_cerrados(self):
        sap = FakeSap([
            doc(1, '2025-06-01'),             # viejo y cerrado: no se trae
            doc(2, '2026-01-06'),             # modificado
            doc(3, '2025-06-01', 'abierto'),  # abierto con fecha vieja
            doc(4, '2025-06-01'),             # se cerró sin cambiar la fecha
        ])
        docs = inc.traer_documentos(sap.traer, [3, 4], AHORA, '2025-01-01')
        self.assertEqual(sorted(d['DocEntry'] for d in docs), [2, 3, 4])

    def test_pide_los_cerrados_en_grupos(self):
        sap = FakeSap([doc(n, '2025-06-01') for n in range(1, 46)])
        docs = inc.traer_documentos(sap.traer, range(1, 46), AHORA, '2025-01-01')
        self.assertEqual(len(docs), 45)
        self.assertEqual(len(sap.filtros), 4)

    def test_un_documento_borrado_en_sap_no_corta(self):
        self.assertEqual(inc.traer_documentos(FakeSap([]).traer, [9], AHORA, '2025-01-01'), [])


class Filtros(unittest.TestCase):
    def test_fechas_en_hora_argentina(self):
        self.assertEqual(
            inc.filtro_documentos(AHORA, '2025-01-01'),
            "(UpdateDate ge '2026-01-03' or DocumentStatus eq 'bost_Open')"
            " and DocDate ge '2025-01-01'",
        )
        self.assertEqual(inc.filtro_pagos(AHORA, 77), "DocEntry gt 77 or DocDate ge '2025-12-28'")


class Sql(unittest.TestCase):
    def test_reemplazo_en_una_transaccion(self):
        sql = inc.sql_reemplazo('p.d.t', 'p.d.s', ['a', 'b'], 'a', True)
        self.assertEqual(sql.split('\n'), [
            'BEGIN TRANSACTION;',
            'DELETE FROM `p.d.t` WHERE `a` IN UNNEST(@claves);',
            'INSERT INTO `p.d.t` (`a`, `b`) SELECT `a`, `b` FROM `p.d.s`;',
            'COMMIT TRANSACTION;',
        ])

    def test_sin_filas_solo_borra(self):
        # Un pago que se quedó sin cheques: no usar una stage de otra corrida.
        self.assertNotIn('INSERT', inc.sql_reemplazo('t', 's', ['a'], 'a', False))


class Script(unittest.TestCase):
    def test_los_siete_documentos_pasan_por_cargar_documentos(self):
        with open(os.path.join(SCRIPTS, 'sync_sap_to_bigquery.py'), encoding='utf-8') as f:
            arbol = ast.parse(f.read())
        llamadas = [n for n in ast.walk(arbol) if isinstance(n, ast.Call)
                    and getattr(n.func, 'id', '') == 'cargar_documentos']
        self.assertEqual(
            sorted(c.args[1].value for c in llamadas),
            ['CREDIT_NOTES', 'DELIVERIES', 'INVOICES', 'ORDERS', 'PURCHASE_ORDERS',
             'QUOTATIONS', 'RETURNS'],
        )


if __name__ == '__main__':
    unittest.main()
