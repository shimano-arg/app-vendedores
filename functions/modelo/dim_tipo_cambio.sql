WITH cotizacion AS (
  SELECT fecha, UPPER(TRIM(moneda)) AS moneda, tasa
  FROM `app-vendedores-shimano.shimano_app.sap_tipo_cambio_raw`
  WHERE fecha IS NOT NULL AND moneda IS NOT NULL AND tasa > 0
  QUALIFY ROW_NUMBER() OVER (PARTITION BY fecha, UPPER(TRIM(moneda)) ORDER BY _sync_timestamp DESC) = 1
),
-- Cada moneda arranca en su primera cotización: antes no hay de dónde arrastrar.
dias AS (
  SELECT moneda, fecha
  FROM (SELECT moneda, MIN(fecha) AS desde FROM cotizacion GROUP BY moneda),
    UNNEST(GENERATE_DATE_ARRAY(
      desde, DATE_ADD(CURRENT_DATE('America/Argentina/Buenos_Aires'), INTERVAL 365 DAY)
    )) AS fecha
)
SELECT
  d.fecha,
  d.moneda,
  LAST_VALUE(c.tasa IGNORE NULLS) OVER (
    PARTITION BY d.moneda ORDER BY d.fecha ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
  ) AS tasa_ars,
  c.tasa IS NULL AS es_arrastrada
FROM dias d
LEFT JOIN cotizacion c USING (fecha, moneda)
