-- Control de shimano_stg.app_rendiciones contra las vistas de hoy. Todo tiene que dar 0.
-- Si entró una rendición entre la carga y el control puede dar 1 o 2: repetir a los 5 minutos.
-- v_rendiciones solo muestra los documentos de tipo "gasto": se comparan esos.
WITH stg AS (SELECT * FROM `app-vendedores-shimano.shimano_stg.app_rendiciones`),
vivos AS (SELECT document_id, timestamp, operation, data FROM stg WHERE NOT borrado),
vista AS (SELECT document_id, timestamp, operation, data FROM `app-vendedores-shimano.shimano_app.rendiciones_raw_raw_latest`),
rendiciones AS (
  SELECT document_id AS id, JSON_VALUE(data, '$.vendor') AS vendedor, JSON_VALUE(data, '$.status') AS estado,
    JSON_VALUE(data, '$.moneda') AS moneda, SAFE_CAST(JSON_VALUE(data, '$.importe') AS FLOAT64) AS importe,
    SAFE_CAST(JSON_VALUE(data, '$.importeUsd') AS FLOAT64) AS importe_usd
  FROM vivos
  WHERE JSON_VALUE(data, '$.tipo') = 'gasto'
  UNION ALL
  SELECT rendicion_id, vendor, status, moneda, importe_ars, importe_usd
  FROM `app-vendedores-shimano.shimano_app.v_rendiciones`
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT document_name) FROM stg) AS repetidos,
  (SELECT COUNT(*) FROM (SELECT * FROM vivos EXCEPT DISTINCT SELECT * FROM vista)) AS solo_en_staging,
  (SELECT COUNT(*) FROM (SELECT * FROM vista EXCEPT DISTINCT SELECT * FROM vivos)) AS solo_en_vista,
  (SELECT COUNT(*) FROM (
    SELECT id FROM rendiciones GROUP BY id
    HAVING COUNT(*) != 2 OR COUNT(DISTINCT TO_JSON_STRING(STRUCT(vendedor, estado, moneda, importe, importe_usd))) != 1
  )) AS rendiciones_con_diferencia
