-- Control de dim_tipo_cambio contra v_dim_tipo_cambio_ffill (dólar, día por día). Todo tiene que dar 0.
-- La vista empieza en 2020 con la cotización vacía hasta la primera: esos días no se comparan.
WITH d AS (SELECT * FROM `app-vendedores-shimano.shimano_model.dim_tipo_cambio`),
v AS (
  SELECT fecha, tasa_usd_ars FROM `app-vendedores-shimano.shimano_app.v_dim_tipo_cambio_ffill`
  WHERE tasa_usd_ars IS NOT NULL
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT CONCAT(moneda, fecha)) FROM d) AS repetidas,
  (SELECT COUNTIF(tasa_ars IS NULL) FROM d) AS sin_tasa,
  (SELECT COUNT(*) FROM v FULL OUTER JOIN (SELECT * FROM d WHERE moneda = 'USD') USING (fecha)
    -- La vista usa el día UTC: entre las 21 y las 24 llega un día más lejos.
    WHERE tasa_usd_ars IS DISTINCT FROM tasa_ars
      AND fecha <= DATE_ADD(CURRENT_DATE('America/Argentina/Buenos_Aires'), INTERVAL 365 DAY)) AS dias_distintos
