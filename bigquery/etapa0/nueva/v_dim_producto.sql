CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_dim_producto`
AS WITH tc_last AS (
  SELECT tasa_usd_ars FROM `app-vendedores-shimano.shimano_app.v_dim_tipo_cambio_ffill`
  WHERE fecha = CURRENT_DATE()
),
-- Etapa 0, error 10: en pesca la familia vacia es 'SIN FAMILIA' (antes 'NO PESCA / S.C.').
pesca AS (
  SELECT
    i.item_code AS sku, i.item_name AS nombre,
    COALESCE(NULLIF(TRIM(i.familia_norm), ''), 'SIN FAMILIA') AS familia,
    COALESCE(NULLIF(TRIM(i.subfamilia_norm), ''), 'SIN SUBFAMILIA') AS subfamilia,
    'PESCA' AS division, i.ciclo_producto, i.valid, i.frozen,
    SAFE_CAST(i.cost_list11_usd AS FLOAT64) AS costo_usd, i.cost_avg_ars AS costo_ars,
    i.price_pesca_ars AS precio_lista_ars,
    SAFE_DIVIDE(i.price_pesca_ars, tc.tasa_usd_ars) AS precio_lista_usd,
    TRUE AS en_maestro
  FROM `app-vendedores-shimano.shimano_app.v_sap_items_enriched` i CROSS JOIN tc_last tc
),
bike AS (
  SELECT
    i.item_code AS sku, i.item_name AS nombre,
    COALESCE(NULLIF(TRIM(i.clase), ''), 'NO PESCA / S.C.') AS familia,
    COALESCE(NULLIF(TRIM(i.subcategoria), ''), 'SIN SUBFAMILIA') AS subfamilia,
    'BIKE' AS division, i.ciclo_producto, i.valid, i.frozen,
    i.cost_usd AS costo_usd, i.cost_avg_ars AS costo_ars,
    SAFE_MULTIPLY(i.price_bike_usd, tc.tasa_usd_ars) AS precio_lista_ars,
    i.price_bike_usd AS precio_lista_usd,
    TRUE AS en_maestro
  FROM `app-vendedores-shimano.shimano_app.sap_items_bike_raw` i CROSS JOIN tc_last tc
),
maestro AS (SELECT * FROM pesca UNION ALL SELECT * FROM bike),
skus_en_facts AS (
  SELECT DISTINCT item_code AS sku FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas` WHERE item_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT item_code FROM `app-vendedores-shimano.shimano_app.v_ofertas_lineas` WHERE item_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT item_code FROM `app-vendedores-shimano.shimano_app.v_ordenes_sap` WHERE item_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT item_code FROM `app-vendedores-shimano.shimano_app.v_remitos_lineas` WHERE item_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT item_code FROM `app-vendedores-shimano.shimano_app.v_rentabilidad_pesca` WHERE item_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT item_code FROM `app-vendedores-shimano.shimano_app.v_rentabilidad_bike` WHERE item_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT sku FROM `app-vendedores-shimano.shimano_app.v_backorder` WHERE sku IS NOT NULL
  UNION DISTINCT SELECT DISTINCT sku FROM `app-vendedores-shimano.shimano_app.v_stock_asignado` WHERE sku IS NOT NULL
  UNION DISTINCT SELECT DISTINCT sku FROM `app-vendedores-shimano.shimano_app.v_pedidos_lines` WHERE sku IS NOT NULL
),
huerfanos AS (
  SELECT f.sku, 'SIN MAESTRO' AS nombre, 'NO PESCA / S.C.' AS familia, 'SIN SUBFAMILIA' AS subfamilia,
    CAST(NULL AS STRING) AS division, CAST(NULL AS STRING) AS ciclo_producto, CAST(NULL AS STRING) AS valid, CAST(NULL AS STRING) AS frozen,
    CAST(NULL AS FLOAT64) AS costo_usd, CAST(NULL AS FLOAT64) AS costo_ars, CAST(NULL AS FLOAT64) AS precio_lista_ars, CAST(NULL AS FLOAT64) AS precio_lista_usd,
    FALSE AS en_maestro
  FROM skus_en_facts f
  LEFT JOIN maestro m ON UPPER(TRIM(m.sku)) = UPPER(TRIM(f.sku))
  WHERE m.sku IS NULL
),
union_all AS (SELECT * FROM maestro UNION ALL SELECT * FROM huerfanos)
SELECT * FROM union_all
QUALIFY ROW_NUMBER() OVER (
  PARTITION BY UPPER(TRIM(sku))
  ORDER BY en_maestro DESC, sku
) = 1;
