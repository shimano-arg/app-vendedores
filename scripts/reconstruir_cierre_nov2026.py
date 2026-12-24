"""Reconstruccion manual del cierre de rentabilidad Bike nov-2026.

Contexto:
  El workflow snapshot-avgprice-sl.yml fallo 3 lunes seguidos
  (2026-11-23, 2026-11-30, 2026-12-07) por SSLError en el runner.
  La semana que la vista v_rentabilidad_bike necesita para el cierre
  de nov-2026 (snapshot_week_start = 2026-12-07) quedo sin snapshot.
  Finanzas no cargo la planilla Paiva mensual (paiva_import_nov2026).

  Admin confirmo (2026-12-10) que los costos de SAP para Bike NO
  cambiaron desde el cierre de noviembre. Esto habilita reconstruir
  el snapshot con el AvgPrice VIGENTE como aproximacion razonable al
  cierre.

Diseno:
  - Reutiliza el extractor de scripts/snapshot_avgprice_sl.py
    (sl_login, ensure_sqlquery_exists, fetch_avgprice_rows). No
    duplica logica de autenticacion ni de paginacion.
  - snapshot_week_start fijo = 2026-12-07 (la semana que la vista
    usa para noviembre; ver v_rentabilidad_bike.sql).
  - cost_source = 'oitm_avg_price_reconstruido_nov2026_<yyyymmdd>':
      * Matchea 'oitm_avg_price%' -> la vista lo reconoce.
      * NO matchea 'oitm_avg_price_sl%' -> el workflow normal no lo
        pisa en la limpieza (el DELETE del productivo filtra ese
        patron especifico).
      * NO matchea 'paiva_import%' -> no se hace pasar por cierre
        oficial de Finanzas.
      * Prioridad ELSE (99) en el CTE css_cierre_dedup: solo se
        usa si no hay otra fuente mejor en la misma semana. Si en
        el futuro Finanzas carga paiva_import_nov2026, la vista lo
        preferira automaticamente.
  - snapshot_at = CURRENT_TIMESTAMP() -> fecha real de extraccion.

Modos:
  --dry-run (default):
      Extrae de SL + calcula cobertura/diffs contra BQ en read-only.
      Escribe reporte + CSV en ./reporte-reconstruccion/.
      NO toca BQ ni Firestore de escritura.
  --execute:
      Hace BEGIN TRANSACTION / DELETE / INSERT / COMMIT en BQ.
      El DELETE filtra solo la fuente reconstruida (idempotente).
      REQUIERE autorizacion explicita de Admin + Mariano.

Reversa (ver docs/ADR_RECONSTRUCCION_CIERRE_NOV2026.md):
  DELETE FROM `<project>.shimano_app.costo_snapshot_semanal`
  WHERE snapshot_week_start = DATE '2026-12-07'
    AND cost_source LIKE 'oitm_avg_price_reconstruido_nov2026_%';
"""
from __future__ import annotations

import argparse
import csv
import os
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import requests
from registro_publico import priv  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
# Nucleo puro (constantes + builders de SQL) - aislado para que los
# tests no necesiten firebase_admin / google.cloud.bigquery.
from reconstruir_cierre_nov2026_core import (  # noqa: E402
    WEEK_START,
    COST_SOURCE_PREFIX,
    SNAPSHOT_16NOV,
    build_sql_reconstruccion,
)
# Reuso del extractor productivo (fix TLS incluido via SL_CA_BUNDLE).
from snapshot_avgprice_sl import (  # noqa: E402
    sl_login,
    sl_logout,
    ensure_sqlquery_exists,
    fetch_avgprice_rows,
    resolve_sl_password,
    init_firebase_admin,
    init_bq,
    MIN_FILAS_VALIDAS,
    BQ_PROJECT,
    TABLE,
)
from sl_ca_bundle import configure_session_verify, SlCaBundleError  # noqa: E402

OUTPUT_DIR = Path(os.environ.get(
    'RECONSTRUCCION_OUTPUT_DIR',
    './reporte-reconstruccion',
))


def extraer_avgprice_sl() -> list[dict]:
    """Extrae AvgPrice via SL (read-only). Devuelve la lista completa
    de filas con AvgPrice > 0."""
    fs = init_firebase_admin()
    sl = (fs.collection('app_config').document('sap_integration').get()
          .to_dict() or {}).get('serviceLayer', {})
    url_base = sl.get('url', '').rstrip('/')
    company_db = sl.get('companyDB') or sl.get('CompanyDB') or ''
    username = sl.get('username') or sl.get('userName') or ''
    if not (url_base and company_db and username):
        print('[FATAL] serviceLayer config incompleta', file=sys.stderr)
        sys.exit(3)
    pwd = resolve_sl_password()

    session = requests.Session()
    try:
        configure_session_verify(session)
    except SlCaBundleError as e:
        print(f'[FATAL] CA bundle: {e}', file=sys.stderr)
        sys.exit(8)

    try:
        sl_login(session, url_base, company_db, username, pwd)
        if not ensure_sqlquery_exists(session, url_base, dry_run=False):
            print('[FATAL] AVGPRICE_BQ no existe en SAP', file=sys.stderr)
            sys.exit(10)
        rows = fetch_avgprice_rows(session, url_base)
        print(f'[extract] TOTAL filas SL: {len(rows)}')
        con_precio = [r for r in rows if (r.get('AvgPrice') or 0) > 0]
        if len(con_precio) < MIN_FILAS_VALIDAS:
            print(f'[FATAL] solo {len(con_precio)} filas con AvgPrice > 0; '
                  f'minimo {MIN_FILAS_VALIDAS}', file=sys.stderr)
            sys.exit(13)
        return con_precio
    finally:
        sl_logout(session, url_base)


def calcular_cobertura_y_diffs(bq_client, avgprice_rows: list[dict]) -> dict:
    """Simula la cobertura de v_rentabilidad_bike nov-2026 si cargaramos
    estos AvgPrice como snapshot de la semana 2026-12-07. Devuelve dict
    con FACT_PROD, FACT_INST, NC_PROD, NC_INST + diffs contra snapshot
    2026-11-16.

    No modifica BQ. Hace read-only queries contra v_rentabilidad_bike y
    costo_snapshot_semanal.
    """
    nuevo_por_sku = {str(r.get('ItemCode') or '').strip(): float(r.get('AvgPrice') or 0)
                     for r in avgprice_rows}
    nuevo_por_sku = {k: v for k, v in nuevo_por_sku.items() if k and v > 0}

    # 1) Cobertura: contra v_rentabilidad_bike noviembre 2026, pero
    #    reemplazando el valor de costo_finanzas_ars por una simulacion:
    #    si item_code esta en nuevo_por_sku, tiene costo; sino NULL.
    sku_list = sorted(nuevo_por_sku.keys())
    # Para evitar un IN con miles de valores, cargo una tabla temporal
    # via UNNEST de STRUCTs.
    structs = ', '.join(
        f"STRUCT('{k.replace(chr(39), chr(39)+chr(39))}' AS sku)"
        for k in sku_list
    )
    q_cobertura = f"""
    WITH sim AS (
      SELECT sku FROM UNNEST([{structs}]) AS t
    ),
    ventas AS (
      SELECT v.item_code, v.doc_kind, v.venta_neta_ars,
        (v.item_code LIKE 'ING_%' OR v.item_code LIKE 'ENV_%') AS es_inst
      FROM `{BQ_PROJECT}.shimano_app.v_rentabilidad_bike` v
      WHERE v.doc_date >= DATE '2026-11-01'
        AND v.doc_date <  DATE '2026-12-01'
    )
    SELECT
      doc_kind, es_inst,
      COUNT(*) AS lineas_total,
      COUNTIF(item_code IN (SELECT sku FROM sim)) AS lineas_con_costo_sim,
      ROUND(SUM(venta_neta_ars), 2) AS venta_total,
      ROUND(SUM(IF(item_code IN (SELECT sku FROM sim), venta_neta_ars, 0)), 2) AS venta_con_costo_sim
    FROM ventas
    GROUP BY doc_kind, es_inst
    ORDER BY doc_kind, es_inst
    """
    buckets = list(bq_client.query(q_cobertura).result())

    # 2) SKUs facturados en nov SIN costo en la simulacion.
    q_sin_costo = f"""
    WITH sim AS (
      SELECT sku FROM UNNEST([{structs}]) AS t
    ),
    skus_nov AS (
      SELECT item_code, SUM(venta_neta_ars) AS venta, COUNT(*) AS lineas
      FROM `{BQ_PROJECT}.shimano_app.v_rentabilidad_bike`
      WHERE doc_date >= DATE '2026-11-01' AND doc_date < DATE '2026-12-01'
      GROUP BY item_code
    )
    SELECT item_code, lineas, ROUND(venta, 2) AS venta
    FROM skus_nov
    WHERE item_code NOT IN (SELECT sku FROM sim)
    ORDER BY ABS(venta) DESC
    LIMIT 100
    """
    sin_costo = list(bq_client.query(q_sin_costo).result())

    # 3) Diffs vs snapshot 2026-11-16 (ultimo bueno).
    q_diffs = f"""
    WITH prev AS (
      SELECT item_code, cost_avg_ars AS price_16nov
      FROM `{BQ_PROJECT}.shimano_app.costo_snapshot_semanal`
      WHERE snapshot_week_start = DATE '{SNAPSHOT_16NOV.isoformat()}'
        AND cost_source = 'oitm_avg_price_sl_20261116'
    ),
    nuevo AS (
      SELECT sku AS item_code
      FROM UNNEST([{structs}]) AS t
    )
    SELECT item_code FROM prev
    """
    prev_rows = list(bq_client.query(q_diffs).result())
    prev_por_sku = {r['item_code']: None for r in prev_rows}
    # Rellenar prev_por_sku con los AvgPrice del 16/11 usando otra query
    # (porque UNNEST + IN de miles no es eficiente, mejor subir el union):
    q_prev_prices = f"""
    SELECT item_code, cost_avg_ars AS price_16nov
    FROM `{BQ_PROJECT}.shimano_app.costo_snapshot_semanal`
    WHERE snapshot_week_start = DATE '{SNAPSHOT_16NOV.isoformat()}'
      AND cost_source = 'oitm_avg_price_sl_20261116'
    """
    for r in bq_client.query(q_prev_prices).result():
        prev_por_sku[r['item_code']] = float(r['price_16nov'] or 0)

    # Comparar
    diffs = []
    for sku, price_hoy in nuevo_por_sku.items():
        price_prev = prev_por_sku.get(sku)
        if price_prev is None or price_prev == 0:
            continue
        pct = (price_hoy - price_prev) / price_prev
        if abs(pct) >= 0.01:
            diffs.append({
                'item_code': sku,
                'price_16nov': round(price_prev, 2),
                'price_hoy': round(price_hoy, 2),
                'diff_pct': round(pct * 100, 2),
            })
    diffs.sort(key=lambda d: abs(d['diff_pct']), reverse=True)

    return {
        'skus_extraidos': len(nuevo_por_sku),
        'buckets': [dict(r) for r in buckets],
        'sin_costo_top': [dict(r) for r in sin_costo],
        'diffs_vs_16nov': diffs,
    }


def escribir_reporte(output_dir: Path, cost_source: str,
                     stats: dict, avgprice_rows: list[dict]) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    yyyymmdd = datetime.now(timezone(timedelta(hours=-3))).strftime('%Y%m%d_%H%M%S')

    # CSV
    csv_path = output_dir / f'avgprice_extracted_{yyyymmdd}.csv'
    with csv_path.open('w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['item_code', 'avg_price_ars', 'extracted_at_art'])
        extracted_at = datetime.now(timezone(timedelta(hours=-3))).isoformat()
        for r in avgprice_rows:
            price = float(r.get('AvgPrice') or 0)
            if price <= 0:
                continue
            w.writerow([str(r.get('ItemCode') or '').strip(), f'{price:.2f}', extracted_at])

    # Markdown
    md_path = output_dir / 'reporte_simulacion.md'
    with md_path.open('w', encoding='utf-8') as f:
        f.write(f'# Simulacion reconstruccion cierre Bike nov-2026\n\n')
        f.write(f'- Ejecutado: {datetime.now(timezone(timedelta(hours=-3))).isoformat()} ART\n')
        f.write(f'- SKUs extraidos (AvgPrice > 0): **{stats["skus_extraidos"]}**\n')
        f.write(f'- Semana destino: `{WEEK_START.isoformat()}`\n')
        f.write(f'- cost_source propuesto: `{cost_source}`\n')
        f.write(f'- Autorizacion: Admin confirmo 2026-12-10 "costos no '
                f'cambiaron desde cierre nov" + Mariano autorizo reconstruccion\n\n')

        f.write('## Cobertura por bucket (simulacion)\n\n')
        f.write('| doc_kind | es_institucional | lineas_total | lineas_con_costo_sim | '
                'cov_lineas | venta_total | venta_con_costo_sim | cov_venta |\n')
        f.write('|---|---|---|---|---|---|---|---|\n')
        for b in stats['buckets']:
            l_tot = b['lineas_total']
            l_cc = b['lineas_con_costo_sim']
            v_tot = b['venta_total']
            v_cc = b['venta_con_costo_sim']
            cov_l = f'{(l_cc / l_tot * 100):.1f}%' if l_tot else 'n/a'
            cov_v = f'{(v_cc / v_tot * 100):.1f}%' if v_tot else 'n/a'
            f.write(f'| {b["doc_kind"]} | {b["es_inst"]} | {l_tot} | {l_cc} | '
                    f'{cov_l} | {v_tot} | {v_cc} | {cov_v} |\n')
        f.write('\n')

        f.write(f'## SKUs facturados en nov SIN costo en la simulacion (top {len(stats["sin_costo_top"])} por venta abs)\n\n')
        f.write('| item_code | lineas | venta (ARS) |\n|---|---|---|\n')
        for s in stats['sin_costo_top']:
            f.write(f'| {s["item_code"]} | {s["lineas"]} | {s["venta"]} |\n')
        f.write('\n')

        f.write(f'## Diferencias vs snapshot 2026-11-16 (|diff| >= 1%, top por magnitud)\n\n')
        f.write(f'Total SKUs con diff >= 1%: **{len(stats["diffs_vs_16nov"])}**\n\n')
        f.write('| item_code | price_16nov | price_hoy | diff_% |\n|---|---|---|---|\n')
        for d in stats['diffs_vs_16nov'][:50]:
            f.write(f'| {d["item_code"]} | {d["price_16nov"]} | {d["price_hoy"]} | {d["diff_pct"]} |\n')
        f.write('\n')

        f.write('## SQL que se ejecutaria (BEGIN/COMMIT TRANSACTION)\n\n')
        f.write('```sql\n')
        f.write('BEGIN TRANSACTION;\n')
        f.write(f"DELETE FROM `{TABLE}`\n")
        f.write(f"WHERE snapshot_week_start = DATE('{WEEK_START.isoformat()}')\n")
        f.write(f"  AND cost_source LIKE '{COST_SOURCE_PREFIX}%';\n")
        f.write(f"INSERT INTO `{TABLE}` (snapshot_week_start, snapshot_at, item_code, cost_avg_ars, cost_source)\n")
        f.write(f"SELECT DATE('{WEEK_START.isoformat()}'), CURRENT_TIMESTAMP(), t.item_code, t.cost_avg_ars, '{cost_source}'\n")
        f.write(f"FROM UNNEST([...{stats['skus_extraidos']} STRUCTs...]) AS t;\n")
        f.write('COMMIT TRANSACTION;\n')
        f.write('```\n\n')

        f.write('## SQL de revert (solo esta reconstruccion)\n\n')
        f.write('```sql\n')
        f.write(f"DELETE FROM `{TABLE}`\n")
        f.write(f"WHERE snapshot_week_start = DATE('{WEEK_START.isoformat()}')\n")
        f.write(f"  AND cost_source LIKE '{COST_SOURCE_PREFIX}%';\n")
        f.write('```\n')


def main():
    ap = argparse.ArgumentParser()
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument('--dry-run', action='store_true',
                   help='Extrae + simula + reporte. NO toca BQ.')
    g.add_argument('--execute', action='store_true',
                   help='Carga real a BQ. Requiere OK previo de Admin + Mariano.')
    args = ap.parse_args()

    yyyymmdd = datetime.now(timezone(timedelta(hours=-3))).strftime('%Y%m%d')
    cost_source = f'{COST_SOURCE_PREFIX}{yyyymmdd}'
    print(f'[plan] week_start   = {WEEK_START.isoformat()}')
    print(f'[plan] cost_source  = {cost_source}')
    print(f'[plan] modo         = {"EXECUTE (escribe BQ)" if args.execute else "DRY-RUN (no toca BQ)"}')
    print()

    # 1) Extraer AvgPrice (read-only sobre SAP).
    rows = extraer_avgprice_sl()

    if args.dry_run:
        # 2) Simular cobertura + diffs contra BQ (read-only).
        c = init_bq()
        stats = calcular_cobertura_y_diffs(c, rows)
        print(f'[sim] SKUs extraidos:       {stats["skus_extraidos"]}')
        print(f'[sim] buckets cobertura:    {len(stats["buckets"])}')
        print(f'[sim] SKUs sin costo (top): {len(stats["sin_costo_top"])}')
        print(f'[sim] SKUs con diff >=1%:   {len(stats["diffs_vs_16nov"])}')
        escribir_reporte(OUTPUT_DIR, cost_source, stats, rows)
        print(f'[sim] reporte en: {OUTPUT_DIR.resolve()}')
        return

    # 3) Carga real (solo con --execute).
    if not args.execute:
        print('[FATAL] se requiere --dry-run o --execute', file=sys.stderr)
        sys.exit(1)

    print('[exec] construyendo transaccion BQ...')
    sql = build_sql_reconstruccion(rows, cost_source)
    c = init_bq()
    print(f'[exec] target: {TABLE}')
    print(f'[exec] cost_source: {cost_source}')
    print(f'[exec] filas a insertar: {sum(1 for r in rows if (r.get("AvgPrice") or 0) > 0)}')
    job = c.query(sql)
    job.result()
    print(f'[exec] OK bytes_processed={job.total_bytes_processed or 0:,}')
    # Verificacion post.
    q_check = f"""
    SELECT COUNT(*) AS n, COUNT(DISTINCT item_code) AS items,
      ROUND(AVG(cost_avg_ars), 2) AS avg,
      ROUND(MIN(cost_avg_ars), 2) AS mn,
      ROUND(MAX(cost_avg_ars), 2) AS mx
    FROM `{TABLE}`
    WHERE snapshot_week_start = DATE('{WEEK_START.isoformat()}')
      AND cost_source = '{cost_source}'
    """
    rp = list(c.query(q_check).result())[0]
    print(f'[check] rows={rp["n"]} items_unique={rp["items"]} '
          f'avg={priv(rp["avg"])} min={priv(rp["mn"])} max={priv(rp["mx"])}')


if __name__ == '__main__':
    main()
