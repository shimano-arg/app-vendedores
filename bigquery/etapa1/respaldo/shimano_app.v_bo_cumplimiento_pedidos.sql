-- Respaldo etapa 1: definición de producción al 23/12/2026 (INFORMATION_SCHEMA.VIEWS).
-- Volver a crearla tal cual: bigquery/etapa1/baja.py volver
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_bo_cumplimiento_pedidos`
AS WITH base AS (
  SELECT
    document_name,
    JSON_EXTRACT_SCALAR(data, '$.source') AS source,
    JSON_EXTRACT_SCALAR(data, '$.stage') AS stage,
    JSON_EXTRACT_SCALAR(data, '$.transferidoSAP.docNum') AS sap_docnum,
    JSON_EXTRACT_SCALAR(data, '$.ownerVendor') AS vendor,
    JSON_EXTRACT_SCALAR(data, '$.clientName') AS cliente,
    SAFE_CAST(JSON_EXTRACT_SCALAR(data, '$.createdAt._seconds') AS INT64) AS created_sec
  FROM `app-vendedores-shimano.shimano_app.pedidos_raw_raw_latest`
  WHERE data IS NOT NULL
)
SELECT
  DATE_TRUNC(DATE(TIMESTAMP_SECONDS(created_sec), 'America/Argentina/Buenos_Aires'), MONTH) AS mes,
  COUNT(*) AS pedidos_totales_confirmed,
  COUNTIF(source = 'stock-asignado-batch') AS pedidos_via_stock_asig,
  SAFE_DIVIDE(
    COUNTIF(source = 'stock-asignado-batch'),
    COUNT(*)
  ) AS tasa_cumplimiento_pct
FROM base
WHERE sap_docnum IS NOT NULL  -- solo pedidos efectivamente en SAP
  AND created_sec IS NOT NULL
GROUP BY mes
ORDER BY mes DESC
;
