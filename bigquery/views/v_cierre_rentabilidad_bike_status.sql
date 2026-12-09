-- v_cierre_rentabilidad_bike_status
--
-- 2026-12-09 — Vista hermana de v_rentabilidad_bike: expone el estado del
-- cierre por mes para que Power BI decida mostrar "Cierre incompleto" sin
-- convertir costos faltantes en cero.
--
-- No modifica v_rentabilidad_bike. Es aditiva: Power BI puede consumirla
-- como tabla auxiliar y gatear la medida de margen.
--
-- Columnas:
--   anio_contable, mes_contable      Agrupacion natural.
--   mes_start                         Primer dia del mes (DATE).
--   snapshot_week_esperado            DATE primer lunes post fin de mes
--                                     (misma formula que v_rentabilidad_bike).
--   snapshot_rows_en_esa_semana       # filas con cost_source matcheable
--                                     (paiva_import% o oitm_avg_price%) en
--                                     esa semana exacta.
--   snapshot_fuente_principal         STRING: cost_source con mas filas en
--                                     esa semana (NULL si 0 filas).
--   lineas_total, lineas_con_costo    Conteos sobre v_rentabilidad_bike.
--   lineas_prod_total,                Conteos excluyendo codigos no-productivos
--   lineas_prod_con_costo             (ING_*, ENV_*) para separar el ruido.
--   venta_neta_total,                 Importes ARS totales (facturas + NC).
--   venta_neta_con_costo
--   venta_prod_total,                 Importes ARS excluyendo ING_*, ENV_*.
--   venta_prod_con_costo
--   estado_calendario                 STRING:
--                                       'SIN_FACTURAS'  — no hay ventas Bike
--                                                          ese mes.
--                                       'MES_ABIERTO'   — snapshot_week_esperado
--                                                          > hoy ART (el cierre
--                                                          todavia no llego).
--                                       'MES_CERRADO_SIN_SNAPSHOT' — hoy ART
--                                                          >= snapshot_week_esperado
--                                                          y no hay filas de
--                                                          cost_source aceptable
--                                                          en esa semana.
--                                       'MES_CERRADO_CON_SNAPSHOT' — hay snapshot
--                                                          en la semana esperada.
--
-- PBI debe decidir el umbral de completitud (p.ej. cobertura_lineas >= 99%)
-- a partir de las columnas numericas. La vista NO decide "completo vs
-- incompleto" por diseno: la definicion de "aceptable" es un parametro
-- editorial (que hoy Mariano maneja con exclusiones de ING_* y ENV_* en
-- tablas PBI propias).

WITH ventas AS (
  SELECT
    v.anio_contable,
    v.mes_contable,
    v.item_code,
    v.costo_finanzas_ars,
    v.venta_neta_ars
  FROM `app-vendedores-shimano.shimano_app.v_rentabilidad_bike` v
  WHERE v.doc_date >= DATE '2026-01-01'
    AND v.doc_date <= CURRENT_DATE('America/Argentina/Buenos_Aires')
),
meses AS (
  SELECT
    anio_contable,
    mes_contable,
    DATE(anio_contable, mes_contable, 1) AS mes_start,
    COUNT(*) AS lineas_total,
    COUNTIF(costo_finanzas_ars IS NOT NULL) AS lineas_con_costo,
    -- Exclusiones productivas (ING_*, ENV_* no tienen costo por diseno).
    COUNTIF(NOT (item_code LIKE 'ING_%' OR item_code LIKE 'ENV_%')) AS lineas_prod_total,
    COUNTIF(NOT (item_code LIKE 'ING_%' OR item_code LIKE 'ENV_%')
            AND costo_finanzas_ars IS NOT NULL) AS lineas_prod_con_costo,
    ROUND(SUM(venta_neta_ars), 2) AS venta_neta_total,
    ROUND(SUM(IF(costo_finanzas_ars IS NOT NULL, venta_neta_ars, 0)), 2) AS venta_neta_con_costo,
    ROUND(SUM(IF(NOT (item_code LIKE 'ING_%' OR item_code LIKE 'ENV_%'),
                 venta_neta_ars, 0)), 2) AS venta_prod_total,
    ROUND(SUM(IF(NOT (item_code LIKE 'ING_%' OR item_code LIKE 'ENV_%')
                 AND costo_finanzas_ars IS NOT NULL,
                 venta_neta_ars, 0)), 2) AS venta_prod_con_costo
  FROM ventas
  GROUP BY anio_contable, mes_contable
),
snapshot_semana AS (
  SELECT
    m.anio_contable,
    m.mes_contable,
    m.mes_start,
    DATE_ADD(
      LAST_DAY(m.mes_start, MONTH),
      INTERVAL CASE
        WHEN EXTRACT(DAYOFWEEK FROM LAST_DAY(m.mes_start, MONTH)) = 2 THEN 7
        ELSE MOD(9 - EXTRACT(DAYOFWEEK FROM LAST_DAY(m.mes_start, MONTH)), 7)
      END DAY
    ) AS snapshot_week_esperado
  FROM meses m
),
snapshot_cnt AS (
  SELECT
    s.anio_contable,
    s.mes_contable,
    s.snapshot_week_esperado,
    COUNT(c.item_code) AS filas,
    -- Fuente con mas filas (desempate alfabetico para estabilidad).
    ANY_VALUE(c.cost_source HAVING MAX c.cnt_src) AS fuente_principal
  FROM snapshot_semana s
  LEFT JOIN (
    SELECT snapshot_week_start, item_code, cost_source,
           COUNT(*) OVER (PARTITION BY snapshot_week_start, cost_source) AS cnt_src
    FROM `app-vendedores-shimano.shimano_app.costo_snapshot_semanal`
    WHERE cost_source LIKE 'paiva_import%' OR cost_source LIKE 'oitm_avg_price%'
  ) c
    ON c.snapshot_week_start = s.snapshot_week_esperado
  GROUP BY s.anio_contable, s.mes_contable, s.snapshot_week_esperado
)
SELECT
  m.anio_contable,
  m.mes_contable,
  m.mes_start,
  sn.snapshot_week_esperado,
  sn.filas AS snapshot_rows_en_esa_semana,
  sn.fuente_principal AS snapshot_fuente_principal,
  m.lineas_total,
  m.lineas_con_costo,
  m.lineas_prod_total,
  m.lineas_prod_con_costo,
  m.venta_neta_total,
  m.venta_neta_con_costo,
  m.venta_prod_total,
  m.venta_prod_con_costo,
  CASE
    WHEN m.lineas_total = 0
      THEN 'SIN_FACTURAS'
    WHEN sn.snapshot_week_esperado > CURRENT_DATE('America/Argentina/Buenos_Aires')
      THEN 'MES_ABIERTO'
    WHEN sn.filas = 0
      THEN 'MES_CERRADO_SIN_SNAPSHOT'
    ELSE 'MES_CERRADO_CON_SNAPSHOT'
  END AS estado_calendario
FROM meses m
LEFT JOIN snapshot_cnt sn
  ON sn.anio_contable = m.anio_contable
  AND sn.mes_contable = m.mes_contable
ORDER BY m.anio_contable DESC, m.mes_contable DESC
