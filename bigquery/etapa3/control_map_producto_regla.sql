-- Control de map_producto_regla. Todo tiene que dar 0. El resultado por artículo lo mira control_dim_producto.sql.
WITH r AS (SELECT * FROM `app-vendedores-shimano.shimano_model.map_producto_regla`)
SELECT
  COUNT(*) - COUNT(DISTINCT prioridad) AS prioridades_repetidas,
  COUNTIF((item_code IS NULL) = (patron_nombre IS NULL)) AS sin_condicion_o_con_dos,
  COUNTIF(campo NOT IN ('familia', 'subfamilia')) AS campo_mal
FROM r
