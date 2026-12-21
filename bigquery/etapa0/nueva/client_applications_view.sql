CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.client_applications_view`
AS WITH latest AS (
  SELECT document_id, timestamp, operation, data,
    ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY timestamp DESC) AS rn
  -- Etapa 0, error 2: la ultima version se elige entre TODAS las operaciones;
  -- si la ultima es un DELETE, el alta esta borrada y no se muestra.
  FROM `shimano_app.client_applications_raw_raw_changelog`
)
SELECT
  document_id AS application_id,
  JSON_VALUE(data, '$.status') AS status,
  JSON_VALUE(data, '$.cardCodeSap') AS card_code_sap,
  JSON_VALUE(data, '$.titular') AS titular,
  JSON_VALUE(data, '$.comercio') AS comercio,
  JSON_VALUE(data, '$.fantasia') AS fantasia,
  JSON_VALUE(data, '$.cuit') AS cuit,
  JSON_VALUE(data, '$.calle') AS calle,
  JSON_VALUE(data, '$.localidad') AS localidad,
  JSON_VALUE(data, '$.localidadFinal') AS localidad_final,
  JSON_VALUE(data, '$.provincia') AS provincia,
  JSON_VALUE(data, '$.codigoPostal') AS codigo_postal,
  JSON_VALUE(data, '$.email') AS email,
  JSON_VALUE(data, '$.telefonoContacto') AS telefono_contacto,
  JSON_VALUE(data, '$.assignedVendor') AS assigned_vendor,
  JSON_VALUE(data, '$.coverageBy') AS coverage_by,
  JSON_VALUE(data, '$.precaucion') = 'true' AS precaucion,
  JSON_VALUE(data, '$.precaucionReason') AS precaucion_reason,
  JSON_VALUE(data, '$.cliTipo') AS cli_tipo,
  CAST(JSON_VALUE(data, '$.creditoCheque') AS NUMERIC) AS credito_cheque_ars,
  JSON_VALUE(data, '$.sapCardType') AS sap_card_type,
  JSON_VALUE(data, '$.sapValid') AS sap_valid,
  JSON_VALUE(data, '$.sapFrozen') AS sap_frozen,
  JSON_VALUE(data, '$.sapReadyForSL') = 'true' AS sap_ready_for_sl,
  -- v1057: U_DIVISION SAP. 1=BIKE, 2=PESCA, 3=BIKE&PESCA.
  JSON_VALUE(data, '$.sapDivision') AS sap_division,
  JSON_VALUE(data, '$.source') AS source,
  JSON_VALUE(data, '$.leadEstado') AS lead_estado,
  JSON_VALUE(data, '$.manualSapPending') = 'true' AS manual_sap_pending,
  CAST(JSON_VALUE(data, '$.lat') AS FLOAT64) AS lat,
  CAST(JSON_VALUE(data, '$.lng') AS FLOAT64) AS lng,
  JSON_VALUE(data, '$.geoProvider') AS geo_provider,
  JSON_VALUE(data, '$.geoPrecision') AS geo_precision,
  TIMESTAMP(JSON_VALUE(data, '$.createdAt')) AS created_at,
  TIMESTAMP(JSON_VALUE(data, '$.updatedAt')) AS updated_at,
  JSON_VALUE(data, '$.updatedBy') AS updated_by
FROM latest WHERE rn = 1 AND operation != 'DELETE';
