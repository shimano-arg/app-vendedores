-- Error 10: familia por division en v_dim_producto y si cada familia de pesca existe en v_dim_familia.
SELECT IFNULL(division, '(null)') AS division, familia, COUNT(*) AS productos, COUNT(DISTINCT sku) AS skus_unicos,
  COUNTIF(familia NOT IN (SELECT familia FROM `app-vendedores-shimano.shimano_app.v_dim_familia`) AND division = 'PESCA') AS sin_pareja_en_v_dim_familia
FROM `app-vendedores-shimano.shimano_app.v_dim_producto`
GROUP BY 1, 2 ORDER BY 1, 2
