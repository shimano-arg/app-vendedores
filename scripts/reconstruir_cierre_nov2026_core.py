"""Nucleo puro de la reconstruccion cierre nov-2026.

Contiene constantes + builders de SQL, sin imports de firebase_admin
ni google.cloud.bigquery ni requests. Permite testear la logica sin
pagar el costo de instalar deps pesadas en el job `test` del CI.

Patron consistente con scripts/sl_ca_bundle.py (aislado de los
scripts productivos).

El script productivo scripts/reconstruir_cierre_nov2026.py importa
desde aqui y agrega la capa de I/O.
"""
from __future__ import annotations

from datetime import date


# Parametros fijos de la reconstruccion (ver ADR).
WEEK_START = date(2026, 12, 7)
COST_SOURCE_PREFIX = 'oitm_avg_price_reconstruido_nov2026_'
SNAPSHOT_16NOV = date(2026, 11, 16)
TABLE = 'app-vendedores-shimano.shimano_app.costo_snapshot_semanal'


def build_sql_reconstruccion(avgprice_rows: list[dict], cost_source: str) -> str:
    """Transaccion BQ atomica: DELETE (solo fuentes reconstruidas de esta
    semana) + INSERT. Idempotente: un reintento no duplica.

    avgprice_rows: lista de dicts con keys 'ItemCode' (str) y 'AvgPrice'
                   (float). Filas con AvgPrice <= 0 se descartan.
    cost_source:   nombre completo con sufijo yyyymmdd (debe empezar con
                   COST_SOURCE_PREFIX; no se valida aca por simplicidad).
    """
    structs = []
    for r in avgprice_rows:
        price = float(r.get('AvgPrice') or 0)
        if price <= 0:
            continue
        code = str(r.get('ItemCode') or '').replace("'", "''")
        structs.append(f"STRUCT('{code}' AS item_code, {price} AS cost_avg_ars)")
    values_sql = ', '.join(structs)
    sql_delete = (
        f"DELETE FROM `{TABLE}` "
        f"WHERE snapshot_week_start = DATE('{WEEK_START.isoformat()}') "
        f"AND cost_source LIKE '{COST_SOURCE_PREFIX}%';"
    )
    sql_insert = f"""INSERT INTO `{TABLE}`
  (snapshot_week_start, snapshot_at, item_code, cost_avg_ars, cost_source)
SELECT
  DATE('{WEEK_START.isoformat()}'),
  CURRENT_TIMESTAMP(),
  t.item_code,
  t.cost_avg_ars,
  '{cost_source}'
FROM UNNEST([{values_sql}]) AS t;"""
    return (
        "BEGIN TRANSACTION;\n"
        f"{sql_delete}\n"
        f"{sql_insert}\n"
        "COMMIT TRANSACTION;"
    )
