"""2026-12-09 — tests snapshot_avgprice_sl (fix TLS + guards idempotencia).

Cubre los 4 casos que dejamos abiertos en el postmortem del fallo
2026-12-07:

  T1  Respuesta SL vacia -> aborta con sys.exit(13), no toca BQ.
  T2  Respuesta SL parcial (< MIN_FILAS_VALIDAS) -> aborta con sys.exit(13).
  T3  Respuesta SL completa (>= MIN_FILAS_VALIDAS) + sin snapshot previo ->
       build_sql envuelve DELETE+INSERT en BEGIN TRANSACTION / COMMIT.
  T4  Respuesta SL completa + cobertura regression (<90% vs ultimo bueno) ->
       aborta con sys.exit(15) ANTES de tocar BQ.
  T5  Reintento sin duplicados: ejecutar build_sql dos veces con la misma
       semana produce el mismo DELETE (idempotente).

Ejecutar:
  python -m unittest tests.python.test_snapshot_avgprice_sl -v
  python tests/python/test_snapshot_avgprice_sl.py            (modo smoke)

No requiere network, Firestore ni BQ reales. Las dependencias de los
imports top-level del script (firebase_admin, google.cloud.bigquery) se
siguen cargando porque el script las importa top-level, pero NO se invocan
clientes reales — las funciones que probamos son puras.
"""

import io
import os
import sys
import unittest
from datetime import date
from unittest import mock

# Importar el script como modulo. Esta en scripts/ al nivel del repo.
HERE = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(REPO_ROOT, 'scripts'))

import snapshot_avgprice_sl as snap  # noqa: E402


# ----------------------------------------------------------------------
# Helpers
# ----------------------------------------------------------------------

def _rows(n: int, start: int = 1, price: float = 100.0) -> list[dict]:
    """Genera n filas fake {ItemCode, AvgPrice, ItmsGrpCod}."""
    return [
        {'ItemCode': f'SKU{start + i:05d}', 'AvgPrice': price + i, 'ItmsGrpCod': 1}
        for i in range(n)
    ]


class _FakeBQRow:
    """Imita google.cloud.bigquery.Row (Mapping): solo acceso por subscript.

    No expone los campos como attrs. Esto es intencional — si el script
    los leyera como `row.sku_count`, el test seguiría pasando con
    getattr-fallback; pero contra la clase real `row.items` apuntaria al
    metodo `Mapping.items()` y no al campo. Forzamos la ruta
    `row["campo"]` para que test y produccion se comporten igual.
    """
    def __init__(self, data: dict):
        self._data = dict(data)

    def __getitem__(self, k):
        return self._data[k]


class _FakeBQJob:
    """Imita bigquery.QueryJob (result() + list rows)."""
    def __init__(self, rows: list):
        self._rows = rows
        self.total_bytes_processed = 0

    def result(self):
        return self._rows

    def __iter__(self):
        return iter(self._rows)


class _FakeBQClient:
    """Mock de bigquery.Client. Captura las queries ejecutadas.

    Para la query de check_coverage_regression devuelve un row fake con
    los campos que el script espera (`sku_count`, `previous_week`).
    """
    def __init__(self, prev_items: int | None = None,
                 prev_week: date | None = None):
        self.prev_items = prev_items
        self.prev_week = prev_week
        self.queries: list[str] = []

    def query(self, sql: str, *args, **kwargs):
        self.queries.append(sql)
        if 'sku_count' in sql and 'oitm_avg_price_sl' in sql:
            if self.prev_items is None:
                # Sin snapshot previo: previous_week NULL, sku_count = 0.
                return _FakeBQJob([_FakeBQRow({'previous_week': None, 'sku_count': 0})])
            return _FakeBQJob([_FakeBQRow({
                'previous_week': self.prev_week or date(2026, 11, 16),
                'sku_count': self.prev_items,
            })])
        return _FakeBQJob([])


# ----------------------------------------------------------------------
# Tests
# ----------------------------------------------------------------------

class ValidateTests(unittest.TestCase):
    """validate() filtra por AvgPrice>0 y aborta si < MIN_FILAS_VALIDAS."""

    def test_T1_respuesta_vacia_aborta(self):
        # Respuesta SL con 0 filas -> no supera minimo -> exit 13.
        with self.assertRaises(SystemExit) as ctx:
            snap.validate([])
        self.assertEqual(ctx.exception.code, 13)

    def test_T2_respuesta_parcial_aborta(self):
        # 100 filas < 3000 minimo -> exit 13.
        with self.assertRaises(SystemExit) as ctx:
            snap.validate(_rows(100))
        self.assertEqual(ctx.exception.code, 13)

    def test_T2b_filas_con_price_cero_no_cuentan(self):
        # 3001 filas pero todas con AvgPrice=0 -> 0 con_precio -> exit 13.
        bad = [{'ItemCode': f'X{i}', 'AvgPrice': 0, 'ItmsGrpCod': 1}
               for i in range(3001)]
        with self.assertRaises(SystemExit) as ctx:
            snap.validate(bad)
        self.assertEqual(ctx.exception.code, 13)

    def test_T3_respuesta_completa_ok(self):
        # 3500 filas con precio > 0 -> OK, devuelve stats.
        stats = snap.validate(_rows(3500))
        self.assertEqual(stats['total'], 3500)
        self.assertEqual(stats['con_precio'], 3500)
        self.assertEqual(stats['unicos'], 3500)


class BuildSqlTransactionTests(unittest.TestCase):
    """build_sql envuelve DELETE+INSERT en BEGIN TRANSACTION / COMMIT y
    es idempotente por semana + cost_source."""

    def test_T3_build_sql_envuelve_en_transaccion(self):
        rows = _rows(3)
        sql = snap.build_sql(rows, date(2026, 12, 7), 'oitm_avg_price_sl_20261207')
        # Transaccion BQ.
        self.assertIn('BEGIN TRANSACTION', sql)
        self.assertIn('COMMIT TRANSACTION', sql)
        # El DELETE aparece antes que el INSERT.
        idx_del = sql.index('DELETE FROM')
        idx_ins = sql.index('INSERT INTO')
        self.assertLess(idx_del, idx_ins)
        # DELETE limitado a oitm_avg_price_sl% (no toca paiva_import).
        self.assertIn("cost_source LIKE 'oitm_avg_price_sl%'", sql)
        # Semana correcta en ambos statements.
        self.assertIn("DATE('2026-12-07')", sql)
        # El INSERT contiene todas las filas en UNNEST.
        self.assertEqual(sql.count('STRUCT('), 3)

    def test_T3b_filas_con_price_cero_se_descartan_del_insert(self):
        rows = _rows(2) + [{'ItemCode': 'ZERO', 'AvgPrice': 0, 'ItmsGrpCod': 1}]
        sql = snap.build_sql(rows, date(2026, 12, 7), 'oitm_avg_price_sl_20261207')
        # Solo 2 STRUCT, el que tiene AvgPrice=0 NO entra.
        self.assertEqual(sql.count('STRUCT('), 2)
        self.assertNotIn("'ZERO'", sql)

    def test_T5_reintento_mismo_payload_mismo_delete(self):
        # Correr build_sql dos veces con la misma semana/payload produce
        # textualmente el mismo DELETE (idempotente por diseno).
        rows = _rows(5)
        week = date(2026, 12, 7)
        source = 'oitm_avg_price_sl_20261207'
        sql_1 = snap.build_sql(rows, week, source)
        sql_2 = snap.build_sql(rows, week, source)
        # Extraer la linea DELETE de cada uno.
        del_1 = sql_1.split('DELETE FROM')[1].split(';')[0]
        del_2 = sql_2.split('DELETE FROM')[1].split(';')[0]
        self.assertEqual(del_1, del_2)
        # DELETE borra la semana entera para cost_source LIKE
        # oitm_avg_price_sl% -> un segundo run no duplica: borra y reinserta.


class CoverageRegressionTests(unittest.TestCase):
    """check_coverage_regression compara |nuevos| vs |ultimo snap|."""

    def test_T3c_sin_snapshot_previo_devuelve_ok(self):
        # prev_items=None -> primer run, no abortar.
        c = _FakeBQClient(prev_items=None)
        items_nuevos = {f'SKU{i:05d}' for i in range(5000)}
        ok, _msg = snap.check_coverage_regression(c, items_nuevos, date(2026, 12, 7))
        self.assertTrue(ok)

    def test_T3d_cobertura_similar_ok(self):
        # Ultimo tenia 6000 SKUs, nuevo trae 5700 (95%) -> OK.
        c = _FakeBQClient(prev_items=6000)
        items_nuevos = {f'SKU{i:05d}' for i in range(5700)}
        ok, msg = snap.check_coverage_regression(c, items_nuevos, date(2026, 12, 14))
        self.assertTrue(ok, msg)

    def test_T4_cobertura_caida_fatal(self):
        # Ultimo tenia 6000 SKUs, nuevo trae 3000 (50%) -> abortar.
        c = _FakeBQClient(prev_items=6000)
        items_nuevos = {f'SKU{i:05d}' for i in range(3000)}
        ok, msg = snap.check_coverage_regression(c, items_nuevos, date(2026, 12, 14))
        self.assertFalse(ok)
        self.assertIn('REGRESSION', msg)

    def test_T4b_query_usa_cte_latest_week_y_alias_sku_count(self):
        """Regresion guard: la consulta NO debe volver al patron
        `COUNT(DISTINCT item_code) AS items` + QUALIFY, que (a) agregaba
        toda la tabla y (b) chocaba con Row.items() (metodo Mapping)."""
        c = _FakeBQClient(prev_items=5000)
        snap.check_coverage_regression(c, {'X'}, date(2026, 12, 14))
        self.assertEqual(len(c.queries), 1, 'debe correr 1 query')
        q = c.queries[0]
        # CTE explicita de la ultima semana.
        self.assertIn('WITH latest_week AS', q)
        self.assertIn('MAX(snapshot_week_start)', q)
        # Alias defensivo: sku_count (no items).
        self.assertIn('AS sku_count', q)
        self.assertIn('AS previous_week', q)
        # No debe usar el patron viejo.
        self.assertNotIn('AS items', q)
        self.assertNotIn('QUALIFY', q)

    def test_T4c_previous_week_aparece_en_mensaje(self):
        """El mensaje de cobertura debe incluir la semana comparada."""
        c = _FakeBQClient(prev_items=5000, prev_week=date(2026, 11, 16))
        items_nuevos = {f'SKU{i:05d}' for i in range(4900)}
        ok, msg = snap.check_coverage_regression(c, items_nuevos, date(2026, 12, 14))
        self.assertTrue(ok)
        self.assertIn('2026-11-16', msg)


class _FakeLoginResponse:
    def __init__(self, status: int, body=None):
        self.status_code = status
        self.ok = status < 400
        self._body = body

    def json(self):
        if self._body is None:
            raise ValueError('no es JSON')
        return self._body


class FallaExplicitaTests(unittest.TestCase):
    """2026-12-14: login o INSERT fallidos terminan el proceso con exit != 0."""

    def _login(self, resp):
        session = mock.Mock()
        session.post.return_value = resp
        with mock.patch('sys.stderr', new_callable=io.StringIO) as err:
            try:
                snap.sl_login(session, 'https://sl', 'DB', 'user', 'clave-secreta')
                code = 0
            except SystemExit as e:
                code = e.code
        return code, err.getvalue()

    def test_T7_login_401_aborta_con_codigo_y_mensaje_sap(self):
        code, err = self._login(_FakeLoginResponse(
            401, {'error': {'code': 100000027, 'message': {'value': 'Login failed'}}}))
        self.assertEqual(code, 9)
        self.assertIn('HTTP 401', err)
        self.assertIn('Login failed', err)
        self.assertNotIn('clave-secreta', err)

    def test_T7b_login_error_sin_json_aborta(self):
        code, err = self._login(_FakeLoginResponse(502))
        self.assertEqual(code, 9)
        self.assertIn('HTTP 502', err)

    def test_T7c_login_ok_no_aborta(self):
        self.assertEqual(self._login(_FakeLoginResponse(200, {}))[0], 0)

    def test_T8_insert_incompleto_aborta(self):
        for filas, items in ((0, 0), (6352, 6352), (6353, 6352)):
            with self.subTest(filas=filas, items=items):
                with self.assertRaises(SystemExit) as cm:
                    snap.verify_post_load(filas, items, 6353, 6353)
                self.assertEqual(cm.exception.code, 16)

    def test_T8b_insert_completo_ok(self):
        snap.verify_post_load(6353, 6353, 6353, 6353)


class CaBundleIntegrationTests(unittest.TestCase):
    """El fix TLS: snapshot_avgprice_sl importa configure_session_verify."""

    def test_T6_helper_sl_ca_bundle_disponible(self):
        # Verifica que el script expone (via import) el helper SSL correcto.
        self.assertTrue(hasattr(snap, 'configure_session_verify'),
                        'snapshot_avgprice_sl.py debe importar configure_session_verify')
        self.assertTrue(hasattr(snap, 'SlCaBundleError'),
                        'snapshot_avgprice_sl.py debe importar SlCaBundleError')


if __name__ == '__main__':
    unittest.main(verbosity=2)
