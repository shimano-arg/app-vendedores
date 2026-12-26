-- Control de dim_fecha. Todo tiene que dar 0.
SELECT
  COUNT(*) - COUNT(DISTINCT fecha) AS repetidas,
  DATE_DIFF(MAX(fecha), MIN(fecha), DAY) + 1 - COUNT(*) AS dias_faltantes,
  COUNTIF(fecha NOT BETWEEN mes_inicio AND mes_fin) AS mes_mal,
  COUNTIF(es_habil != (dia_semana <= 5)) AS habil_mal
FROM `app-vendedores-shimano.shimano_model.dim_fecha`
