-- Control de dim_producto contra las vistas de hoy, artículo por artículo. Todo tiene que dar 0,
-- menos informar_*.
WITH p AS (SELECT * FROM `app-vendedores-shimano.shimano_model.dim_producto`),
v AS (SELECT * FROM `app-vendedores-shimano.shimano_app.v_dim_producto`),
m AS (SELECT UPPER(TRIM(item_code)) AS item_code, ANY_VALUE(modalidad) AS modalidad
  FROM `app-vendedores-shimano.shimano_app.v_dim_modalidad_sku` GROUP BY 1),
j AS (
  SELECT p.*, v.sku, v.nombre AS nombre_hoy, v.division AS division_hoy,
    IF(v.division = 'BIKE' AND v.familia = 'NO PESCA / S.C.', 'SIN FAMILIA', v.familia) AS familia_hoy,
    v.subfamilia AS subfamilia_hoy, v.costo_usd AS costo_usd_hoy, v.costo_ars AS costo_ars_hoy,
    IF(p.division = 'PESCA', v.precio_lista_ars, v.precio_lista_usd) AS precio_hoy, m.modalidad AS modalidad_hoy
  FROM p LEFT JOIN v ON UPPER(TRIM(v.sku)) = p.item_code LEFT JOIN m ON m.item_code = p.item_code
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT item_code) FROM p) AS repetidos,
  COUNTIF(sku IS NULL) AS solo_en_modelo,
  (SELECT COUNT(*) FROM v LEFT JOIN p ON p.item_code = UPPER(TRIM(v.sku)) WHERE v.en_maestro AND p.item_code IS NULL) AS solo_en_vista,
  COUNTIF(nombre IS DISTINCT FROM nombre_hoy OR division IS DISTINCT FROM division_hoy) AS nombre_o_division_distinta,
  COUNTIF(familia IS DISTINCT FROM familia_hoy OR subfamilia IS DISTINCT FROM subfamilia_hoy) AS familia_distinta,
  COUNTIF(costo_usd IS DISTINCT FROM costo_usd_hoy OR costo_ars IS DISTINCT FROM costo_ars_hoy
    OR precio_lista IS DISTINCT FROM precio_hoy) AS precio_o_costo_distinto,
  COUNTIF(modalidad != modalidad_hoy AND division = 'PESCA') AS informar_modalidad_distinta,
  -- Artículos que solo están en documentos: v_dim_producto los agrega como SIN MAESTRO.
  (SELECT COUNTIF(NOT en_maestro) FROM v) AS informar_sin_maestro
FROM j
