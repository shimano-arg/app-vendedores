"""Tests para scripts/reconstruir_cierre_nov2026.py.

Cubre las funciones puras (build_sql_reconstruccion) y la propiedad
critica del cost_source: NO matchear los patrones que la vista o el
workflow normal consumen de forma excluyente.

Ejecutar:
  python tests/python/test_reconstruir_cierre_nov2026.py

El extractor (SAP SL + BQ cobertura) NO se testea aca: requiere
Firestore + SAP + BQ reales y se valida con el dispatch
workflow_dispatch del workflow dedicado.
"""
import os
import re
import sys
import unittest
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(REPO_ROOT, 'scripts'))

# Importa SOLO el core (sin firebase_admin ni google.cloud.bigquery).
# Patron consistente con test_sl_ca_bundle.py vs sl_ca_bundle.py.
import reconstruir_cierre_nov2026_core as rec  # noqa: E402


def _rows(n, start=1, price=100.0):
    return [
        {'ItemCode': f'SKU{start + i:05d}', 'AvgPrice': price + i, 'ItmsGrpCod': 1}
        for i in range(n)
    ]


def _like_sql(value: str, pattern: str) -> bool:
    """Emula SQL LIKE con '%' (cualquier string) y '_' (1 char).
    Convierte el patron a regex. re.escape() no escapa % ni _, asi
    que hay que manejarlos explicitamente junto con los metachars."""
    special = r'.^$*+?()[]{}|\\'
    parts = []
    for c in pattern:
        if c == '%':
            parts.append('.*')
        elif c == '_':
            parts.append('.')
        elif c in special:
            parts.append('\\' + c)
        else:
            parts.append(c)
    regex = '^' + ''.join(parts) + '$'
    return re.match(regex, value) is not None


class CostSourcePatternTests(unittest.TestCase):
    """Verifica que el cost_source reconstruido tenga las propiedades
    criticas de pattern-matching contra la vista y el workflow normal."""

    def _mk_cost_source(self, yyyymmdd: str = '20261210') -> str:
        return f'{rec.COST_SOURCE_PREFIX}{yyyymmdd}'

    def test_matchea_oitm_avg_price_prefix(self):
        """La vista reconoce via `cost_source LIKE 'oitm_avg_price%'`."""
        cs = self._mk_cost_source()
        self.assertTrue(_like_sql(cs, 'oitm_avg_price%'),
                        f'{cs} debe matchear oitm_avg_price%')

    def test_NO_matchea_oitm_avg_price_sl(self):
        """El DELETE del workflow normal filtra
        `cost_source LIKE 'oitm_avg_price_sl%'`. La reconstruccion
        NO debe entrar en ese filtro; si entrara, un dispatch futuro
        del normal con --fecha 2026-12-07 borraria la reconstruccion.
        """
        cs = self._mk_cost_source()
        self.assertFalse(_like_sql(cs, 'oitm_avg_price_sl%'),
                         f'{cs} NO debe matchear oitm_avg_price_sl%')

    def test_NO_matchea_paiva_import(self):
        """No se hace pasar por cierre oficial de Finanzas."""
        cs = self._mk_cost_source()
        self.assertFalse(_like_sql(cs, 'paiva_import%'),
                         f'{cs} NO debe matchear paiva_import%')

    def test_NO_matchea_paiva_import_semanal(self):
        """No colisiona con el prefijo legacy."""
        cs = self._mk_cost_source()
        self.assertFalse(_like_sql(cs, 'paiva_import_semanal%'),
                         f'{cs} NO debe matchear paiva_import_semanal%')


class BuildSqlReconstruccionTests(unittest.TestCase):
    """build_sql_reconstruccion genera transaccion idempotente."""

    def test_T1_envuelve_en_transaccion(self):
        sql = rec.build_sql_reconstruccion(
            _rows(3), 'oitm_avg_price_reconstruido_nov2026_20261210')
        self.assertIn('BEGIN TRANSACTION', sql)
        self.assertIn('COMMIT TRANSACTION', sql)
        idx_begin = sql.index('BEGIN TRANSACTION')
        idx_delete = sql.index('DELETE FROM')
        idx_insert = sql.index('INSERT INTO')
        idx_commit = sql.index('COMMIT TRANSACTION')
        self.assertLess(idx_begin, idx_delete)
        self.assertLess(idx_delete, idx_insert)
        self.assertLess(idx_insert, idx_commit)

    def test_T2_delete_filtra_solo_fuente_reconstruida(self):
        """El DELETE pre-INSERT debe filtrar por el prefijo
        reconstruido Y la semana. NO debe borrar oitm_avg_price_sl ni
        paiva_import."""
        sql = rec.build_sql_reconstruccion(
            _rows(2), 'oitm_avg_price_reconstruido_nov2026_20261210')
        # Extraer la seccion del DELETE.
        delete_section = sql.split('DELETE FROM')[1].split(';')[0]
        self.assertIn("snapshot_week_start = DATE('2026-12-07')", delete_section)
        self.assertIn("cost_source LIKE 'oitm_avg_price_reconstruido_nov2026_%'",
                      delete_section)
        # Palabra clave que indica error de diseno.
        self.assertNotIn("'oitm_avg_price_sl%'", delete_section,
                         'El DELETE NO debe colisionar con el pattern del job normal')
        self.assertNotIn("'paiva_import%'", delete_section,
                         'El DELETE NO debe tocar fuentes Paiva')

    def test_T3_week_start_fijo_2026_12_07(self):
        """La semana es parametro de diseno del cierre, NO input de runtime."""
        sql = rec.build_sql_reconstruccion(
            _rows(1), 'oitm_avg_price_reconstruido_nov2026_20261210')
        self.assertIn("DATE('2026-12-07')", sql)
        self.assertEqual(rec.WEEK_START, date(2026, 12, 7))

    def test_T4_filas_con_price_cero_se_descartan(self):
        rows = _rows(2) + [{'ItemCode': 'ZERO', 'AvgPrice': 0, 'ItmsGrpCod': 1}]
        sql = rec.build_sql_reconstruccion(
            rows, 'oitm_avg_price_reconstruido_nov2026_20261210')
        self.assertEqual(sql.count('STRUCT('), 2)
        self.assertNotIn("'ZERO'", sql)

    def test_T5_reintento_idempotente(self):
        """Dos corridas consecutivas con el mismo payload generan el
        mismo DELETE: la segunda borra lo que la primera inserto y lo
        recarga sin duplicar."""
        rows = _rows(5)
        cs = 'oitm_avg_price_reconstruido_nov2026_20261210'
        sql1 = rec.build_sql_reconstruccion(rows, cs)
        sql2 = rec.build_sql_reconstruccion(rows, cs)
        del1 = sql1.split('DELETE FROM')[1].split(';')[0]
        del2 = sql2.split('DELETE FROM')[1].split(';')[0]
        self.assertEqual(del1, del2)

    def test_T6_insert_usa_current_timestamp_para_snapshot_at(self):
        """snapshot_at debe ser la fecha real de ejecucion (CURRENT_
        TIMESTAMP() de BQ), no hardcoded ni la fecha de la semana."""
        sql = rec.build_sql_reconstruccion(
            _rows(1), 'oitm_avg_price_reconstruido_nov2026_20261210')
        self.assertIn('CURRENT_TIMESTAMP()', sql)


class ConstantsTests(unittest.TestCase):
    def test_prefix(self):
        self.assertEqual(rec.COST_SOURCE_PREFIX,
                         'oitm_avg_price_reconstruido_nov2026_')

    def test_snapshot_16nov_referencia(self):
        self.assertEqual(rec.SNAPSHOT_16NOV, date(2026, 11, 16))

    def test_table_apunta_a_costo_snapshot_semanal(self):
        self.assertTrue(rec.TABLE.endswith('.shimano_app.costo_snapshot_semanal'))


if __name__ == '__main__':
    unittest.main(verbosity=2)
