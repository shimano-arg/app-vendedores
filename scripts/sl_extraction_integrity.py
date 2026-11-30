"""2026-11-30 — Validación integral de completitud de extracción SL.

R8 §5 (adversarial Mariano): los guards previos (R7 §2) protegían SOLO
``write_stock_json_for_bot``. Pero ``sync_sap_to_firestore.main()`` llama
PRIMERO a:

  1. ``write_catalog``        → ``product_catalog/chunk_N`` + meta.
  2. ``write_stock_snapshot`` → ``app_config/stock_snapshot``.
  3. ``write_price_list``     → ``app_config/price_list``.
  4. ``write_stock_json_for_bot`` → ``stock.json`` (último).

Si la extracción SL es incompleta (paginación interrumpida, ``SL_MAX_ITEMS``
bypasseado por path alternativo, SAP timeout mid-stream), los primeros 3
writes ya mutaron Firestore ANTES de que el guard de stock.json pudiera
abortar. El snapshot productivo quedaba inconsistente (ej. 150 SKUs en
catálogo pero 10.700 esperables).

Este módulo expone ``validate_extraction_complete(...)`` que corre ANTES
de la primera mutación. Si cualquier check falla → ``sys.exit(<codigo>)``
con código único por motivo. Diseño fail-closed.

Aislado de ``sync_sap_to_firestore.py`` para que los tests unit NO dependan
de ``firebase-admin`` (patrón consistente con ``sl_ca_bundle.py`` y
``sl_http_helpers.py``).

Códigos de exit dedicados (NO solapar con los existentes 2,3,4,6,8,9):
  20  → scanned == 0 (extracción vacía).
  21  → scanned < MIN_ITEMS_ABS (piso absoluto, paginación interrumpida).
  22  → scanned > MAX_ITEMS_ABS (safety cap - defensa duplicada).
  23  → items_len != scanned (lista interna desincronizada).
  24  → stock_map_len != scanned (map stock desincronizado).
  25  → pages_count <= 0 (paginación no comenzó).
  26  → SL_MAX_ITEMS > 0 y scanned alcanzó el cap (snapshot parcial
        intencional — prohibido escribir a prod).
"""

from __future__ import annotations

import sys
from typing import Callable, Optional


# ========================================================================
# Constantes
# ========================================================================

# Piso absoluto: menos de 500 items en el grupo PESCA significa que algo
# se rompió a mitad de camino. Mariano confirmó que la base histórica supera
# holgadamente los 500 SKUs (cercano a 10.700). Mantener en sync con el
# piso en ``write_stock_json_for_bot`` (actualmente 500).
MIN_ITEMS_ABS = 500

# Techo absoluto: safety cap redundante. El fetch ya corta con sys.exit(8)
# si scanned > 50000. Acá lo chequeamos como defensa adicional por si el
# fetch retornó sin disparar su cap (ej. retorno temprano por max_items).
MAX_ITEMS_ABS = 50000


class ExtractionIntegrityError(RuntimeError):
    """Se levanta cuando la extracción SL no supera las validaciones.

    En el flujo productivo, el caller (``main``) NO atrapa esta excepción:
    el helper usa ``sys.exit(<codigo>)`` directamente. La excepción existe
    solo para uso en tests (modo ``raise_instead_of_exit=True``).
    """


# ========================================================================
# Helper principal
# ========================================================================


def _default_log(msg: str, /) -> None:
    """Default logger: imprime a stdout con flush."""
    print(msg, flush=True)


def validate_extraction_complete(
    scanned: int,
    pages_count: int,
    items_len: int,
    stock_map_len: int,
    with_stock: int,
    max_items: int,
    *,
    min_items_abs: int = MIN_ITEMS_ABS,
    max_items_abs: int = MAX_ITEMS_ABS,
    log: Callable[[str], None] = _default_log,
    raise_instead_of_exit: bool = False,
) -> None:
    """Valida que la extracción SL sea completa ANTES de la primera mutación.

    Args:
        scanned:         contador de items iterados en ``sl_fetch_items_and_stock``.
        pages_count:     páginas de SL procesadas (>= 1 si al menos una respuesta
                         válida llegó).
        items_len:       ``len(items)`` retornado por el fetch.
        stock_map_len:   ``len(stock_map)`` retornado por el fetch.
        with_stock:      contador de SKUs con stock > 0 (whs 11).
        max_items:       valor de ``SL_MAX_ITEMS`` (0 = sin cap).
        min_items_abs:   piso absoluto (default: ``MIN_ITEMS_ABS``).
        max_items_abs:   techo absoluto (default: ``MAX_ITEMS_ABS``).
        log:             logger inyectable.
        raise_instead_of_exit: si True, levanta ``ExtractionIntegrityError``
                               en vez de ``sys.exit()``. Uso: tests.

    Raises:
        ExtractionIntegrityError: solo si ``raise_instead_of_exit=True``.
        SystemExit:                en flujo productivo.
    """
    def _fail(code: int, msg: str) -> None:
        log(f'[FATAL R8.5] {msg}')
        if raise_instead_of_exit:
            raise ExtractionIntegrityError(f'[exit {code}] {msg}')
        sys.exit(code)

    # 20 — extracción vacía (ya existe guard scanned==0 return 5 en main,
    # pero lo mantenemos acá como defensa integral del helper).
    if scanned == 0:
        _fail(20, 'scanned=0. Extracción vacía: SL no devolvió items.')
        return

    # 25 — paginación no arrancó (defensa adicional: si scanned>0 pero
    # pages_count==0, el estado interno del fetch es inconsistente).
    if pages_count <= 0:
        _fail(25, f'pages_count={pages_count} <= 0 pero scanned={scanned} > 0. Estado interno del fetch inconsistente.')
        return

    # 26 — SL_MAX_ITEMS bypass: si el workflow fue invocado con cap > 0
    # y scanned llegó al cap, el snapshot es intencionalmente parcial y
    # NUNCA debe mutar prod.
    if max_items and max_items > 0 and scanned >= max_items:
        _fail(26,
              f'SL_MAX_ITEMS={max_items} alcanzado (scanned={scanned}). '
              'Snapshot parcial prohibido: no se escribe a Firestore.')
        return

    # 21 — piso absoluto (paginación interrumpida es la hipótesis más
    # probable: SL timeout mid-stream, re-login loop infinito cortado, etc).
    if scanned < min_items_abs:
        _fail(21,
              f'scanned={scanned} < piso MIN_ITEMS_ABS={min_items_abs}. '
              'Posible paginación interrumpida o SAP timeout.')
        return

    # 22 — safety cap redundante. El fetch ya tiene sys.exit(8) si pasa 50k
    # pero lo verificamos acá para defensa en profundidad.
    if scanned > max_items_abs:
        _fail(22,
              f'scanned={scanned} > MAX_ITEMS_ABS={max_items_abs}. '
              'Safety cap: snapshot sospechosamente grande.')
        return

    # 23 — desincronización interna: la lista items debe tener longitud
    # == scanned. Diff > 0 indica que algún code quedó vacío (filtrado por
    # `if not code: continue` en el fetch) pero no decrementó scanned.
    # Diff > 1% es inaceptable (lista principal del catalogo rota).
    if items_len != scanned:
        delta = abs(items_len - scanned)
        tolerance = max(1, int(scanned * 0.01))  # 1%
        if delta > tolerance:
            _fail(23,
                  f'items_len={items_len} != scanned={scanned} (delta={delta} > tolerancia={tolerance}). '
                  'Lista items desincronizada con contador. Catálogo potencialmente corrupto.')
            return

    # 24 — stock_map debe cubrir tantos SKUs como scanned. Un diff != 0
    # indica que algún ItemCode se perdió entre la lista y el map (por
    # ejemplo duplicados colapsando o escrituras saltadas).
    if stock_map_len != scanned:
        delta = abs(stock_map_len - scanned)
        tolerance = max(1, int(scanned * 0.01))  # 1%
        if delta > tolerance:
            _fail(24,
                  f'stock_map_len={stock_map_len} != scanned={scanned} (delta={delta} > tolerancia={tolerance}). '
                  'Map stock desincronizado con catálogo. Writes abortados.')
            return

    # with_stock puede ser 0 legítimamente si todo el stock está en
    # whs excluidos; no lo convertimos en fatal acá. ``write_stock_json_for_bot``
    # tiene el guard `with_stock <= 0 → exit 12` como defensa adicional.
    if with_stock < 0:
        _fail(23, f'with_stock={with_stock} negativo: imposible. Estado interno corrupto.')
        return

    log(f'[R8.5] validate_extraction_complete OK — scanned={scanned} pages={pages_count} items={items_len} stock_map={stock_map_len} with_stock={with_stock} max_items={max_items}')
