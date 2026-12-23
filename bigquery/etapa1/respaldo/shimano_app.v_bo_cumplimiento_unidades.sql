-- Respaldo etapa 1: definición de producción al 23/12/2026 (INFORMATION_SCHEMA.VIEWS).
-- Volver a crearla tal cual: bigquery/etapa1/baja.py volver
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_bo_cumplimiento_unidades`
AS WITH base AS (
  SELECT
    document_name,
    JSON_EXTRACT_SCALAR(data, '$.source') AS source,
    JSON_EXTRACT_SCALAR(data, '$.transferidoSAP.docNum') AS sap_docnum,
    JSON_EXTRACT_SCALAR(data, '$.ownerVendor') AS vendor,
    SAFE_CAST(JSON_EXTRACT_SCALAR(data, '$.createdAt._seconds') AS INT64) AS created_sec,
    JSON_EXTRACT_ARRAY(data, '$.lines') AS lines_arr
  FROM `app-vendedores-shimano.shimano_app.pedidos_raw_raw_latest`
  WHERE data IS NOT NULL
    AND JSON_EXTRACT_SCALAR(data, '$.transferidoSAP.docNum') IS NOT NULL
),
lines_flat AS (
  SELECT
    b.document_name,
    b.source,
    b.vendor,
    DATE_TRUNC(DATE(TIMESTAMP_SECONDS(b.created_sec), 'America/Argentina/Buenos_Aires'), MONTH) AS mes,
    JSON_EXTRACT_SCALAR(line, '$.state') AS line_state,
    SAFE_CAST(JSON_EXTRACT_SCALAR(line, '$.qty') AS FLOAT64) AS qty,
    SAFE_CAST(JSON_EXTRACT_SCALAR(line, '$.precio') AS FLOAT64) AS precio
  FROM base b,
       UNNEST(b.lines_arr) AS line
  WHERE b.created_sec IS NOT NULL
)
SELECT
  mes,
  SUM(IF(line_state IN ('confirmed', 'invoiced', 'ASIG'), qty, 0)) AS unidades_totales,
  SUM(IF(line_state IN ('confirmed', 'invoiced', 'ASIG') AND source = 'stock-asignado-batch', qty, 0)) AS unidades_via_stock_asig,
  SAFE_DIVIDE(
    SUM(IF(line_state IN ('confirmed', 'invoiced', 'ASIG') AND source = 'stock-asignado-batch', qty, 0)),
    SUM(IF(line_state IN ('confirmed', 'invoiced', 'ASIG'), qty, 0))
  ) AS tasa_cumplimiento_pct,
  -- Monto $ (coherente con la qty: solo lineas confirmed/invoiced/ASIG)
  SUM(IF(line_state IN ('confirmed', 'invoiced', 'ASIG'), qty * COALESCE(precio, 0), 0)) AS monto_total_ars,
  SUM(IF(line_state IN ('confirmed', 'invoiced', 'ASIG') AND source = 'stock-asignado-batch', qty * COALESCE(precio, 0), 0)) AS monto_via_stock_asig_ars
FROM lines_flat
GROUP BY mes
ORDER BY mes DESC
;
