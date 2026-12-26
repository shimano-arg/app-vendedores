SELECT DISTINCT
  document_id AS campaign_id,
  UPPER(TRIM(sku)) AS item_code
FROM `app-vendedores-shimano.shimano_stg.app_campanias`, UNNEST(JSON_VALUE_ARRAY(data, '$.skus')) AS sku
WHERE NOT borrado AND NULLIF(TRIM(sku), '') IS NOT NULL
