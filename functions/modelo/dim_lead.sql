-- Una fila por solicitud de alta vigente, en cualquier estado. Las borradas no figuran.
-- La app guarda las fechas de dos maneras: como texto y como {_seconds, _nanoseconds}.
SELECT
  l.document_id AS application_id,
  JSON_VALUE(l.data, '$.status') AS estado,
  JSON_VALUE(l.data, '$.leadEstado') AS lead_estado,
  JSON_VALUE(l.data, '$.manualSapPending') = 'true' AS pendiente_de_sap,
  NULLIF(UPPER(TRIM(JSON_VALUE(l.data, '$.cardCodeSap'))), '') AS card_code,
  COALESCE(NULLIF(JSON_VALUE(l.data, '$.fantasia'), ''), NULLIF(JSON_VALUE(l.data, '$.comercio'), '')) AS nombre,
  COALESCE(v.vendedor_key, 'SIN_ASIGNAR') AS vendedor_key,
  p.provincia_codigo,
  NULLIF(TRIM(COALESCE(JSON_VALUE(l.data, '$.localidadFinal'), JSON_VALUE(l.data, '$.localidad'))), '') AS localidad,
  COALESCE(
    SAFE_CAST(JSON_VALUE(l.data, '$.createdAt') AS TIMESTAMP),
    TIMESTAMP_MICROS(SAFE_CAST(JSON_VALUE(l.data, '$.createdAt._seconds') AS INT64) * 1000000
      + DIV(IFNULL(SAFE_CAST(JSON_VALUE(l.data, '$.createdAt._nanoseconds') AS INT64), 0), 1000))
  ) AS creada_en,
  COALESCE(
    SAFE_CAST(JSON_VALUE(l.data, '$.updatedAt') AS TIMESTAMP),
    TIMESTAMP_MICROS(SAFE_CAST(JSON_VALUE(l.data, '$.updatedAt._seconds') AS INT64) * 1000000
      + DIV(IFNULL(SAFE_CAST(JSON_VALUE(l.data, '$.updatedAt._nanoseconds') AS INT64), 0), 1000))
  ) AS actualizada_en
FROM `app-vendedores-shimano.shimano_stg.app_altas` l
LEFT JOIN `app-vendedores-shimano.shimano_model.map_vendedor_alias` v
  ON v.alias = UPPER(TRIM(JSON_VALUE(l.data, '$.assignedVendor')))
LEFT JOIN `app-vendedores-shimano.shimano_model.map_provincia_alias` p
  ON p.alias = REGEXP_REPLACE(NORMALIZE(UPPER(TRIM(JSON_VALUE(l.data, '$.provincia'))), NFD), r'\p{Mn}', '')
