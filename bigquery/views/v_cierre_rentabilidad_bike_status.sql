-- v_cierre_rentabilidad_bike_status
--
-- 2026-12-09 — Vista hermana de v_rentabilidad_bike: expone el estado del
-- cierre por mes para que Power BI decida mostrar "Cierre incompleto" sin
-- convertir costos faltantes en cero.
--
-- No modifica v_rentabilidad_bike. Es aditiva: Power BI puede consumirla
-- como tabla auxiliar y gatear la medida de margen.
--
-- Diseno 2026-12-09 (segunda ronda, pedido Mariano):
--   * FACTURA y NOTA_CREDITO se exponen por separado para que NO se
--     compensen en la cobertura. Una cobertura de venta "alta" en NCs no
--     puede tapar la falta de costo en facturas (o viceversa).
--   * Los codigos ING_* y ENV_* (ingresos y envios) se cuentan en un
--     bucket "institucional" aparte. NO se asume que deben excluirse:
--     la vista los muestra, Finanzas / Power BI deciden el umbral.
--
-- Cuatro buckets por mes:
--   bucket_fact_prod   doc_kind=FACTURA        AND NOT (ING_*/ENV_*)
--   bucket_fact_inst   doc_kind=FACTURA        AND     (ING_*/ENV_*)
--   bucket_nc_prod     doc_kind=NOTA_CREDITO   AND NOT (ING_*/ENV_*)
--   bucket_nc_inst     doc_kind=NOTA_CREDITO   AND     (ING_*/ENV_*)
--
-- Por bucket se exponen:
--   lineas_*_total        Conteo de lineas.
--   lineas_*_con_costo    Conteo de lineas con costo_finanzas_ars NOT NULL.
--   venta_*_total         SUM(venta_neta_ars). NC es negativo por sign=-1.
--   venta_*_con_costo     SUM(venta_neta_ars WHERE costo NOT NULL).
--
-- Mas: snapshot_week_esperado, snapshot_rows_en_esa_semana,
--      snapshot_fuente_principal, estado_calendario.
--
-- Power BI usa estas columnas para construir dos coberturas separadas:
--   cobertura_lineas_fact_prod = lineas_fact_prod_con_costo / lineas_fact_prod_total
--   cobertura_venta_fact_prod  = venta_fact_prod_con_costo  / venta_fact_prod_total
-- y gatea la medida de margen oficial con AND de ambas sobre un umbral que
-- Finanzas define (editorial). Ver docs/CIERRE_BIKE_PLAYBOOK.md.

WITH ventas AS (
  SELECT
    v.anio_contable,
    v.mes_contable,
    v.item_code,
    v.doc_kind,
    (v.item_code LIKE 'ING_%' OR v.item_code LIKE 'ENV_%') AS es_institucional,
    v.costo_finanzas_ars,
    v.venta_neta_ars
  FROM `app-vendedores-shimano.shimano_app.v_rentabilidad_bike` v
  WHERE v.doc_date >= DATE '2026-01-01'
    AND v.doc_date <= CURRENT_DATE('America/Argentina/Buenos_Aires')
),
agg_por_mes AS (
  SELECT
    anio_contable,
    mes_contable,
    DATE(anio_contable, mes_contable, 1) AS mes_start,

    -- bucket_fact_prod
    COUNTIF(doc_kind = 'FACTURA'      AND NOT es_institucional)
      AS lineas_fact_prod_total,
    COUNTIF(doc_kind = 'FACTURA'      AND NOT es_institucional AND costo_finanzas_ars IS NOT NULL)
      AS lineas_fact_prod_con_costo,
    ROUND(SUM(IF(doc_kind = 'FACTURA'      AND NOT es_institucional, venta_neta_ars, 0)), 2)
      AS venta_fact_prod_total,
    ROUND(SUM(IF(doc_kind = 'FACTURA'      AND NOT es_institucional AND costo_finanzas_ars IS NOT NULL, venta_neta_ars, 0)), 2)
      AS venta_fact_prod_con_costo,

    -- bucket_fact_inst (ING_*, ENV_*)
    COUNTIF(doc_kind = 'FACTURA'      AND es_institucional)
      AS lineas_fact_inst_total,
    COUNTIF(doc_kind = 'FACTURA'      AND es_institucional AND costo_finanzas_ars IS NOT NULL)
      AS lineas_fact_inst_con_costo,
    ROUND(SUM(IF(doc_kind = 'FACTURA'      AND es_institucional, venta_neta_ars, 0)), 2)
      AS venta_fact_inst_total,
    ROUND(SUM(IF(doc_kind = 'FACTURA'      AND es_institucional AND costo_finanzas_ars IS NOT NULL, venta_neta_ars, 0)), 2)
      AS venta_fact_inst_con_costo,

    -- bucket_nc_prod (notas de credito, producto)
    COUNTIF(doc_kind = 'NOTA_CREDITO' AND NOT es_institucional)
      AS lineas_nc_prod_total,
    COUNTIF(doc_kind = 'NOTA_CREDITO' AND NOT es_institucional AND costo_finanzas_ars IS NOT NULL)
      AS lineas_nc_prod_con_costo,
    ROUND(SUM(IF(doc_kind = 'NOTA_CREDITO' AND NOT es_institucional, venta_neta_ars, 0)), 2)
      AS venta_nc_prod_total,
    ROUND(SUM(IF(doc_kind = 'NOTA_CREDITO' AND NOT es_institucional AND costo_finanzas_ars IS NOT NULL, venta_neta_ars, 0)), 2)
      AS venta_nc_prod_con_costo,

    -- bucket_nc_inst (notas de credito, institucional)
    COUNTIF(doc_kind = 'NOTA_CREDITO' AND es_institucional)
      AS lineas_nc_inst_total,
    COUNTIF(doc_kind = 'NOTA_CREDITO' AND es_institucional AND costo_finanzas_ars IS NOT NULL)
      AS lineas_nc_inst_con_costo,
    ROUND(SUM(IF(doc_kind = 'NOTA_CREDITO' AND es_institucional, venta_neta_ars, 0)), 2)
      AS venta_nc_inst_total,
    ROUND(SUM(IF(doc_kind = 'NOTA_CREDITO' AND es_institucional AND costo_finanzas_ars IS NOT NULL, venta_neta_ars, 0)), 2)
      AS venta_nc_inst_con_costo,

    -- Totales por doc_kind (conveniencia; no sustituyen a los buckets).
    COUNTIF(doc_kind = 'FACTURA')      AS lineas_fact_total_all,
    COUNTIF(doc_kind = 'NOTA_CREDITO') AS lineas_nc_total_all,
    COUNT(*) AS lineas_total_all
  FROM ventas
  GROUP BY anio_contable, mes_contable
),
mes_sem AS (
  SELECT
    *,
    DATE_ADD(LAST_DAY(mes_start, MONTH),
      INTERVAL CASE
        WHEN EXTRACT(DAYOFWEEK FROM LAST_DAY(mes_start, MONTH)) = 2 THEN 7
        ELSE MOD(9 - EXTRACT(DAYOFWEEK FROM LAST_DAY(mes_start, MONTH)), 7)
      END DAY) AS snapshot_week_esperado
  FROM agg_por_mes
),
snap_por_semana AS (
  SELECT snapshot_week_start, cost_source, COUNT(*) AS filas
  FROM `app-vendedores-shimano.shimano_app.costo_snapshot_semanal`
  WHERE cost_source LIKE 'paiva_import%' OR cost_source LIKE 'oitm_avg_price%'
  GROUP BY snapshot_week_start, cost_source
),
snap_top AS (
  SELECT snapshot_week_start, cost_source AS fuente_principal, filas,
    ROW_NUMBER() OVER (PARTITION BY snapshot_week_start ORDER BY filas DESC, cost_source) AS rn
  FROM snap_por_semana
),
snap_agg AS (
  SELECT snapshot_week_start,
    SUM(filas) AS filas_total,
    MAX(IF(rn = 1, fuente_principal, NULL)) AS fuente_principal
  FROM snap_top
  GROUP BY snapshot_week_start
)
SELECT
  m.anio_contable,
  m.mes_contable,
  m.mes_start,
  m.snapshot_week_esperado,
  COALESCE(s.filas_total, 0) AS snapshot_rows_en_esa_semana,
  s.fuente_principal AS snapshot_fuente_principal,

  -- Buckets (4 x 4 columnas = 16 cols).
  m.lineas_fact_prod_total, m.lineas_fact_prod_con_costo,
  m.venta_fact_prod_total,  m.venta_fact_prod_con_costo,

  m.lineas_fact_inst_total, m.lineas_fact_inst_con_costo,
  m.venta_fact_inst_total,  m.venta_fact_inst_con_costo,

  m.lineas_nc_prod_total,   m.lineas_nc_prod_con_costo,
  m.venta_nc_prod_total,    m.venta_nc_prod_con_costo,

  m.lineas_nc_inst_total,   m.lineas_nc_inst_con_costo,
  m.venta_nc_inst_total,    m.venta_nc_inst_con_costo,

  -- Totales de conveniencia (NO usar como criterio de cierre: mezclan
  -- doc_kind, pueden compensarse).
  m.lineas_fact_total_all,
  m.lineas_nc_total_all,
  m.lineas_total_all,

  CASE
    WHEN m.lineas_total_all = 0
      THEN 'SIN_FACTURAS'
    WHEN m.snapshot_week_esperado > CURRENT_DATE('America/Argentina/Buenos_Aires')
      THEN 'MES_ABIERTO'
    WHEN COALESCE(s.filas_total, 0) = 0
      THEN 'MES_CERRADO_SIN_SNAPSHOT'
    ELSE 'MES_CERRADO_CON_SNAPSHOT'
  END AS estado_calendario

FROM mes_sem m
LEFT JOIN snap_agg s
  ON s.snapshot_week_start = m.snapshot_week_esperado
ORDER BY m.anio_contable DESC, m.mes_contable DESC
