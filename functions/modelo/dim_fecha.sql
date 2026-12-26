SELECT
  fecha,
  EXTRACT(YEAR FROM fecha) AS anio,
  EXTRACT(MONTH FROM fecha) AS mes,
  DATE_TRUNC(fecha, MONTH) AS mes_inicio,
  LAST_DAY(fecha) AS mes_fin,
  FORMAT_DATE('%Y-%m', fecha) AS anio_mes,
  DATE_TRUNC(fecha, ISOWEEK) AS semana_inicio,
  EXTRACT(ISOWEEK FROM fecha) AS semana_iso,
  MOD(EXTRACT(DAYOFWEEK FROM fecha) + 5, 7) + 1 AS dia_semana,
  EXTRACT(DAYOFWEEK FROM fecha) BETWEEN 2 AND 6 AS es_habil
FROM UNNEST(GENERATE_DATE_ARRAY(
  DATE '2020-01-01',
  DATE_ADD(CURRENT_DATE('America/Argentina/Buenos_Aires'), INTERVAL 365 DAY)
)) AS fecha
