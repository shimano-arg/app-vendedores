-- Un artículo por código. Precio y costo quedan en la moneda en que los informa SAP: la conversión
-- la hace cada reporte con dim_tipo_cambio (regla 3). Si se guardara convertido, cambiaría todos los días.
-- En SAP, la familia es U_CATEGORIA (cat) y la subfamilia es U_FAMILIA (fam).
WITH pesca AS (
  SELECT UPPER(TRIM(item_code)) AS item_code, item_code AS item_code_sap, item_name AS nombre,
    NULLIF(cat, '') AS familia_sap, NULLIF(fam, '') AS subfamilia_sap,
    ciclo_producto, valid, frozen,
    CAST(price_pesca_ars AS FLOAT64) AS precio_lista, SAFE_CAST(cost_list11_usd AS FLOAT64) AS costo_usd, cost_avg_ars AS costo_ars
  FROM `app-vendedores-shimano.shimano_app.sap_items_raw`
  WHERE NULLIF(TRIM(item_code), '') IS NOT NULL
),
regla AS (
  SELECT p.item_code, r.campo, r.valor
  FROM pesca p
  JOIN `app-vendedores-shimano.shimano_model.map_producto_regla` r
    ON (r.item_code IS NULL OR r.item_code = p.item_code_sap)
    AND (r.patron_nombre IS NULL OR REGEXP_CONTAINS(UPPER(p.nombre), r.patron_nombre))
  QUALIFY ROW_NUMBER() OVER (PARTITION BY p.item_code, r.campo ORDER BY r.prioridad) = 1
),
todos AS (
  SELECT p.item_code, p.nombre, 'PESCA' AS division,
    COALESCE(NULLIF(TRIM(COALESCE(p.familia_sap, f.valor)), ''), 'SIN FAMILIA') AS familia,
    COALESCE(NULLIF(TRIM(COALESCE(p.subfamilia_sap, s.valor)), ''), 'SIN SUBFAMILIA') AS subfamilia,
    p.familia_sap IS NOT NULL AS familia_de_sap,
    CAST(NULL AS STRING) AS marca, CAST(NULL AS STRING) AS modelo,
    p.ciclo_producto, p.valid, p.frozen, p.precio_lista, 'ARS' AS precio_lista_moneda, p.costo_usd, p.costo_ars
  FROM pesca p
  LEFT JOIN regla f ON f.item_code = p.item_code AND f.campo = 'familia'
  LEFT JOIN regla s ON s.item_code = p.item_code AND s.campo = 'subfamilia'
  UNION ALL
  SELECT UPPER(TRIM(item_code)), item_name, 'BIKE',
    COALESCE(NULLIF(TRIM(clase), ''), 'SIN FAMILIA'),
    COALESCE(NULLIF(TRIM(subcategoria), ''), 'SIN SUBFAMILIA'),
    NULLIF(TRIM(clase), '') IS NOT NULL,
    NULLIF(TRIM(marca), ''), NULLIF(TRIM(modelo), ''),
    ciclo_producto, valid, frozen, price_bike_usd, 'USD', cost_usd, cost_avg_ars
  FROM `app-vendedores-shimano.shimano_app.sap_items_bike_raw`
  WHERE NULLIF(TRIM(item_code), '') IS NOT NULL
)
SELECT
  t.*,
  -- Misma regla que v_dim_modalidad_sku.
  CASE
    WHEN division != 'PESCA' OR familia NOT IN ('CAÑAS', 'REEL') THEN 'Sin modalidad'
    WHEN REGEXP_CONTAINS(LOWER(CONCAT(IFNULL(nombre, ''), subfamilia)), 'surf') THEN 'Surfcasting y costa'
    WHEN REGEXP_CONTAINS(LOWER(CONCAT(IFNULL(nombre, ''), subfamilia)), 'pejerrey')
      OR subfamilia = 'FW Telescopic' THEN 'Pejerrey y telescópicas'
    WHEN REGEXP_CONTAINS(LOWER(IFNULL(nombre, '')), 'casting') THEN 'Casting'
    WHEN REGEXP_CONTAINS(LOWER(IFNULL(nombre, '')), 'spinning') THEN 'Spinning'
    ELSE 'Rotativo y otros'
  END AS modalidad,
  TRUE AS en_maestro
FROM todos t
