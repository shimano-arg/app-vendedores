-- Control de shimano_stg.app_campanias contra las vistas de hoy. Todo tiene que dar 0.
-- Las vistas de campañas (v_campanias_*) leen campaigns_raw, que el sync de SAP copia de la app
-- 5 veces por día. Si cambió una campaña después de esa copia puede dar 1 o 2: repetir después
-- de la próxima corrida.
WITH stg AS (SELECT * FROM `app-vendedores-shimano.shimano_stg.app_campanias`),
vivos AS (SELECT document_id, timestamp, operation, data FROM stg WHERE NOT borrado),
vista AS (SELECT document_id, timestamp, operation, data FROM `app-vendedores-shimano.shimano_app.campaigns_raw_raw_latest`),
campanias AS (
  SELECT document_id AS id, JSON_VALUE(data, '$.name') AS nombre, JSON_VALUE(data, '$.targetType') AS tipo_objetivo,
    SAFE_CAST(JSON_VALUE(data, '$.targetAmount') AS FLOAT64) AS objetivo,
    ARRAY_LENGTH(JSON_QUERY_ARRAY(data, '$.skus')) AS articulos
  FROM vivos
  UNION ALL
  SELECT campaign_id, name, target_type, target_amount, skus_count
  FROM `app-vendedores-shimano.shimano_app.campaigns_raw`
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT document_name) FROM stg) AS repetidos,
  (SELECT COUNT(*) FROM (SELECT * FROM vivos EXCEPT DISTINCT SELECT * FROM vista)) AS solo_en_staging,
  (SELECT COUNT(*) FROM (SELECT * FROM vista EXCEPT DISTINCT SELECT * FROM vivos)) AS solo_en_vista,
  (SELECT COUNT(*) FROM (
    SELECT id FROM campanias GROUP BY id
    HAVING COUNT(*) != 2 OR COUNT(DISTINCT TO_JSON_STRING(STRUCT(nombre, tipo_objetivo, objetivo, articulos))) != 1
  )) AS campanias_con_diferencia
