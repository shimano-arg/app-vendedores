"""2026-11-30 — Tests R8 §5 extraction integrity (validate_extraction_complete).

Verifica que ``validate_extraction_complete`` aborta ANTES de la primera
mutación cuando la extracción SL fue incompleta o truncada. Diseño adversarial:
cada caso negativo asegura que la función levanta ``ExtractionIntegrityError``
(modo tests) con un código de salida único (20-26).

El helper vive en ``scripts/sl_extraction_integrity.py`` aislado del script
productivo ``sync_sap_to_firestore.py`` que tiene imports top-level de
``firebase-admin`` con ``sys.exit(2)`` si falta. El aislamiento permite que
los tests corran en el CI ``test`` job con solo ``requests`` instalado
(patron consistente con ``scripts/sl_ca_bundle.py`` y ``scripts/sl_http_helpers.py``).

Ejecutar:
  python -m pytest tests/python/test_sync_sap_integrity.py -v
  python tests/python/test_sync_sap_integrity.py            (smoke)
"""

import os
import sys
import unittest

# Agregar scripts/ al path para importar el helper puro.
SCRIPTS_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    'scripts',
)
sys.path.insert(0, SCRIPTS_DIR)

from sl_extraction_integrity import (  # noqa: E402
    ExtractionIntegrityError,
    MIN_ITEMS_ABS,
    MAX_ITEMS_ABS,
    validate_extraction_complete,
)


# ============================================================================
# Helper: MockFirestore para test T6 (ningún write ante fallos).
# ============================================================================


class MockFirestore:
    """Mock mínimo para registrar escrituras. Levanta en caso de call.

    Uso: en T6 (mock de orden de operaciones) construimos un mock y
    verificamos que ``write_count == 0`` tras un intento de extracción
    inválida. En la práctica NO llamamos a los writers reales de
    ``sync_sap_to_firestore.py`` (requieren firebase-admin). El test
    simula la secuencia ``validate_extraction_complete() → raise →
    los writes NUNCA se ejecutan``.
    """

    def __init__(self):
        self.write_count = 0
        self.writes = []

    def record_write(self, target: str, payload: dict):
        self.write_count += 1
        self.writes.append((target, payload))


# ============================================================================
# Tests
# ============================================================================


class ValidateExtractionCompleteTests(unittest.TestCase):
    """Tests para validate_extraction_complete: happy path + 5+ negativos."""

    def _call(self, **overrides):
        """Construye kwargs válidos y aplica overrides.

        Happy-path default: 800 SKUs, 50 páginas, consistente, 600 con stock,
        sin max_items cap.
        """
        logs = []
        kwargs = dict(
            scanned=800,
            pages_count=50,
            items_len=800,
            stock_map_len=800,
            with_stock=600,
            max_items=0,
            log=logs.append,
            raise_instead_of_exit=True,
        )
        kwargs.update(overrides)
        validate_extraction_complete(**kwargs)
        return logs

    # ------------------------------------------------------------------
    # POSITIVOS
    # ------------------------------------------------------------------

    def test_T1_happy_path_800_skus_passes(self):
        """800 SKUs > piso 500, consistente → PASS, log OK."""
        logs = self._call()
        self.assertTrue(any('validate_extraction_complete OK' in m for m in logs),
                        f'log debe confirmar OK. logs={logs}')

    def test_T7_happy_path_minimum_valid_at_floor(self):
        """Caso en el piso exacto: scanned == MIN_ITEMS_ABS (no debe fallar)."""
        # La regla es `scanned < min_items_abs` → piso incluido es válido.
        logs = self._call(
            scanned=MIN_ITEMS_ABS,
            items_len=MIN_ITEMS_ABS,
            stock_map_len=MIN_ITEMS_ABS,
            with_stock=100,
        )
        self.assertTrue(any('OK' in m for m in logs),
                        f'scanned=={MIN_ITEMS_ABS} debe pasar (piso inclusivo). logs={logs}')

    # ------------------------------------------------------------------
    # NEGATIVOS (5+)
    # ------------------------------------------------------------------

    def test_T2_scanned_below_floor_raises_exit_21(self):
        """scanned=10 < piso 500 → raises con exit code 21."""
        with self.assertRaises(ExtractionIntegrityError) as ctx:
            self._call(scanned=10, items_len=10, stock_map_len=10, with_stock=0)
        self.assertIn('exit 21', str(ctx.exception))
        self.assertIn('piso', str(ctx.exception).lower())

    def test_T3_max_items_cap_hit_raises_exit_26(self):
        """SL_MAX_ITEMS=100 scanned=100 → raises exit 26 (snapshot parcial)."""
        with self.assertRaises(ExtractionIntegrityError) as ctx:
            self._call(scanned=100, items_len=100, stock_map_len=100,
                       with_stock=50, max_items=100)
        self.assertIn('exit 26', str(ctx.exception))
        self.assertIn('SL_MAX_ITEMS', str(ctx.exception))
        self.assertIn('parcial', str(ctx.exception).lower())

    def test_T4_scanned_zero_raises_exit_20(self):
        """scanned=0 (extracción vacía) → raises exit 20."""
        with self.assertRaises(ExtractionIntegrityError) as ctx:
            self._call(scanned=0, items_len=0, stock_map_len=0, with_stock=0)
        self.assertIn('exit 20', str(ctx.exception))

    def test_T5_pagination_interrupted_scanned_less_than_expected(self):
        """Paginación interrumpida: scanned=200 < piso 500 → exit 21.

        Caso real: SAP timeout mid-stream, re-login loop infinito cortado,
        `break` tras excepción silenciada (que ya no ocurre tras R7 §2),
        etc. El fetch retorna con ``scanned=200`` pero la base real tiene
        10.700 SKUs. Validamos que el guard dispara con código 21 (piso
        absoluto), no 20 (vacío) ni 22 (techo).
        """
        with self.assertRaises(ExtractionIntegrityError) as ctx:
            self._call(scanned=200, pages_count=12, items_len=200,
                       stock_map_len=200, with_stock=50)
        self.assertIn('exit 21', str(ctx.exception))
        # Mensaje debe ser accionable: mencionar "paginación" o "timeout".
        self.assertIn('paginación', str(ctx.exception).lower())

    def test_T6a_pages_count_zero_with_scanned_positive_raises_exit_25(self):
        """pages_count<=0 pero scanned>0 → estado interno inconsistente, exit 25."""
        with self.assertRaises(ExtractionIntegrityError) as ctx:
            self._call(scanned=800, pages_count=0, items_len=800,
                       stock_map_len=800, with_stock=600)
        self.assertIn('exit 25', str(ctx.exception))

    def test_T6b_items_len_desync_raises_exit_23(self):
        """items_len != scanned (delta > 1%) → exit 23 (lista desincronizada)."""
        # scanned=1000, items_len=500 (delta 500 > 1% * 1000 = 10)
        with self.assertRaises(ExtractionIntegrityError) as ctx:
            self._call(scanned=1000, items_len=500, stock_map_len=1000,
                       with_stock=400)
        self.assertIn('exit 23', str(ctx.exception))

    def test_T6c_stock_map_len_desync_raises_exit_24(self):
        """stock_map_len != scanned (delta > 1%) → exit 24."""
        with self.assertRaises(ExtractionIntegrityError) as ctx:
            self._call(scanned=1000, items_len=1000, stock_map_len=500,
                       with_stock=400)
        self.assertIn('exit 24', str(ctx.exception))

    def test_T6d_safety_cap_exceeded_raises_exit_22(self):
        """scanned > 50000 → exit 22 (safety cap redundante)."""
        with self.assertRaises(ExtractionIntegrityError) as ctx:
            self._call(scanned=50_001, items_len=50_001, stock_map_len=50_001,
                       with_stock=10_000)
        self.assertIn('exit 22', str(ctx.exception))

    def test_T6e_items_len_small_tolerance_allowed(self):
        """items_len = scanned - 1 dentro de tolerancia 1% → PASS.

        Edge case: items puede tener 1-2 codes vacíos filtrados sin que eso
        signifique corrupción. La tolerancia del 1% evita ruido.
        """
        # scanned=1000, items_len=999 (delta 1 < 1% * 1000 = 10 tolerancia)
        logs = self._call(scanned=1000, items_len=999, stock_map_len=1000,
                          with_stock=800)
        self.assertTrue(any('OK' in m for m in logs),
                        f'Delta items < 1% debe pasar. logs={logs}')

    # ------------------------------------------------------------------
    # T-MOCK: MockFirestore registra 0 writes cuando validate falla
    # ------------------------------------------------------------------

    def test_T_MOCK_firestore_receives_zero_writes_on_validation_failure(self):
        """Mock del flujo main(): validate falla → ningún write a Firestore.

        Simula la secuencia productiva:
          1. sl_fetch devuelve scanned=10 (incompleto).
          2. main() llama validate_extraction_complete(scanned=10, ...).
          3. validate levanta ExtractionIntegrityError.
          4. write_catalog, write_stock_snapshot, write_price_list,
             write_stock_json_for_bot NO se ejecutan (código siguiente
             nunca se alcanza).
        """
        mock_db = MockFirestore()

        def _simulate_main_flow():
            # Paso 1: fetch simulado devuelve cantidad inválida.
            scanned_from_fetch = 10
            # Paso 2: guard. Si falla, levanta y aborta.
            validate_extraction_complete(
                scanned=scanned_from_fetch,
                pages_count=1,
                items_len=scanned_from_fetch,
                stock_map_len=scanned_from_fetch,
                with_stock=0,
                max_items=0,
                raise_instead_of_exit=True,
            )
            # Pasos 3+ NUNCA deben ejecutarse si la validación falla.
            mock_db.record_write('product_catalog/chunk_0', {'items': []})
            mock_db.record_write('app_config/stock_snapshot', {'stock': {}})
            mock_db.record_write('app_config/price_list', {'prices': {}})

        with self.assertRaises(ExtractionIntegrityError):
            _simulate_main_flow()

        # Invariante clave: 0 writes a Firestore tras fallo de validación.
        self.assertEqual(mock_db.write_count, 0,
                         f'Firestore NO debe recibir writes si validación falla. Writes={mock_db.writes}')


if __name__ == '__main__':
    # Soporta `python tests/python/test_sync_sap_integrity.py` (modo smoke CI).
    unittest.main(verbosity=2)
