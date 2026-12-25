-- Control de shimano_stg.app_altas contra las vistas de hoy. Todo tiene que dar 0.
-- client_applications_vigente se rearma cada 60 minutos: si cambió un alta después, puede dar
-- 1 o 2. Repetir después de la próxima corrida de refrescarVigentesBqCF.
WITH stg AS (SELECT * FROM `app-vendedores-shimano.shimano_stg.app_altas`),
vivos AS (SELECT document_id, timestamp, operation, data FROM stg WHERE NOT borrado),
vista AS (SELECT document_id, timestamp, operation, data FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`),
altas AS (
  SELECT document_id AS id, JSON_VALUE(data, '$.status') AS estado, JSON_VALUE(data, '$.cardCodeSap') AS cliente,
    JSON_VALUE(data, '$.assignedVendor') AS vendedor, JSON_VALUE(data, '$.provincia') AS provincia
  FROM vivos
  UNION ALL
  SELECT application_id, status, card_code_sap, assigned_vendor, provincia
  FROM `app-vendedores-shimano.shimano_app.client_applications_view`
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT document_name) FROM stg) AS repetidos,
  (SELECT COUNT(*) FROM (SELECT * FROM vivos EXCEPT DISTINCT SELECT * FROM vista)) AS solo_en_staging,
  (SELECT COUNT(*) FROM (SELECT * FROM vista EXCEPT DISTINCT SELECT * FROM vivos)) AS solo_en_vista,
  (SELECT COUNT(*) FROM (
    SELECT id FROM altas GROUP BY id
    HAVING COUNT(*) != 2 OR COUNT(DISTINCT TO_JSON_STRING(STRUCT(estado, cliente, vendedor, provincia))) != 1
  )) AS altas_con_diferencia
