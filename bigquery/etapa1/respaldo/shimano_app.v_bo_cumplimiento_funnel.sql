-- Respaldo etapa 1: definición de producción al 23/12/2026 (INFORMATION_SCHEMA.VIEWS).
-- Volver a crearla tal cual: bigquery/etapa1/baja.py volver
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_bo_cumplimiento_funnel`
AS WITH ever_had_bo AS (
  -- Pedidos que alguna vez tuvieron una linea state='BO' (en cualquier operacion del changelog)
  SELECT DISTINCT c.document_name
  FROM `app-vendedores-shimano.shimano_app.pedidos_raw_raw_changelog` c,
       UNNEST(JSON_EXTRACT_ARRAY(c.data, '$.lines')) AS line
  WHERE c.data IS NOT NULL
    AND JSON_EXTRACT_SCALAR(line, '$.state') = 'BO'
),
current_state AS (
  -- Estado actual (ultimo snapshot) de los pedidos
  SELECT
    document_name,
    JSON_EXTRACT_SCALAR(data, '$.source') AS source,
    JSON_EXTRACT_SCALAR(data, '$.stage') AS stage,
    JSON_EXTRACT_SCALAR(data, '$.transferidoSAP.docNum') AS sap_docnum,
    SAFE_CAST(JSON_EXTRACT_SCALAR(data, '$.createdAt._seconds') AS INT64) AS created_sec
  FROM `app-vendedores-shimano.shimano_app.pedidos_raw_raw_latest`
  WHERE data IS NOT NULL
),
funnel AS (
  SELECT
    DATE_TRUNC(DATE(TIMESTAMP_SECONDS(cs.created_sec), 'America/Argentina/Buenos_Aires'), MONTH) AS mes,
    COUNT(*) AS total_pedidos_mes,
    COUNTIF(cs.document_name IN (SELECT document_name FROM ever_had_bo)) AS pedidos_con_bo_historico,
    COUNTIF(cs.sap_docnum IS NOT NULL AND cs.document_name IN (SELECT document_name FROM ever_had_bo)) AS pedidos_con_bo_que_llegaron_a_sap,
    COUNTIF(cs.source = 'stock-asignado-batch') AS pedidos_via_stock_asig_batch,
    COUNTIF(cs.source = 'stock-asignado-batch' AND cs.sap_docnum IS NOT NULL) AS pedidos_via_stock_asig_batch_en_sap
  FROM current_state cs
  WHERE cs.created_sec IS NOT NULL
  GROUP BY mes
)
SELECT
  mes,
  total_pedidos_mes,
  pedidos_con_bo_historico,
  pedidos_con_bo_que_llegaron_a_sap,
  pedidos_via_stock_asig_batch,
  pedidos_via_stock_asig_batch_en_sap,
  -- Etapa A->B: de los que tuvieron BO, cuantos llegaron a SAP (eventual fulfillment)
  SAFE_DIVIDE(pedidos_con_bo_que_llegaron_a_sap, pedidos_con_bo_historico) AS tasa_bo_a_sap_pct,
  -- Etapa B->C: de los pedidos SAP, cuantos vinieron del flujo STOCK ASIG (adopcion)
  SAFE_DIVIDE(pedidos_via_stock_asig_batch_en_sap, pedidos_con_bo_que_llegaron_a_sap) AS tasa_adopcion_stock_asig_pct
FROM funnel
ORDER BY mes DESC
;
