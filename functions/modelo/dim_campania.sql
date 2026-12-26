-- Los artículos de cada campaña están en puente_campania_articulo.
SELECT
  document_id AS campaign_id,
  JSON_VALUE(data, '$.name') AS nombre,
  JSON_VALUE(data, '$.familia') AS familia,
  JSON_VALUE(data, '$.subfamilia') AS subfamilia,
  JSON_VALUE(data, '$.targetType') AS objetivo_tipo,
  SAFE_CAST(JSON_VALUE(data, '$.targetAmount') AS FLOAT64) AS objetivo,
  SAFE_CAST(SUBSTR(JSON_VALUE(data, '$.startDate'), 1, 10) AS DATE) AS fecha_inicio,
  SAFE_CAST(SUBSTR(JSON_VALUE(data, '$.endDate'), 1, 10) AS DATE) AS fecha_fin,
  JSON_VALUE(data, '$.scope') AS alcance,
  JSON_VALUE_ARRAY(data, '$.scopeValues') AS alcance_valores,
  COALESCE(
    SAFE_CAST(JSON_VALUE(data, '$.archivedAt') AS TIMESTAMP),
    TIMESTAMP_MICROS(SAFE_CAST(JSON_VALUE(data, '$.archivedAt._seconds') AS INT64) * 1000000
      + DIV(IFNULL(SAFE_CAST(JSON_VALUE(data, '$.archivedAt._nanoseconds') AS INT64), 0), 1000))
  ) AS archivada_en,
  COALESCE(
    SAFE_CAST(JSON_VALUE(data, '$.createdAt') AS TIMESTAMP),
    TIMESTAMP_MICROS(SAFE_CAST(JSON_VALUE(data, '$.createdAt._seconds') AS INT64) * 1000000
      + DIV(IFNULL(SAFE_CAST(JSON_VALUE(data, '$.createdAt._nanoseconds') AS INT64), 0), 1000))
  ) AS creada_en
FROM `app-vendedores-shimano.shimano_stg.app_campanias`
WHERE NOT borrado
