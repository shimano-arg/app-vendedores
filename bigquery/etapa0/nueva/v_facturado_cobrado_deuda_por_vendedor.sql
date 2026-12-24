CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_facturado_cobrado_deuda_por_vendedor` AS
WITH facturas AS (
  SELECT
    inv.card_code,
    inv.doc_date,
    EXTRACT(YEAR FROM inv.doc_date) AS anio,
    EXTRACT(MONTH FROM inv.doc_date) AS mes,
    SAFE_CAST(inv.doc_total AS FLOAT64) AS doc_total_ars,
    COALESCE(SAFE_CAST(inv.paid_to_date AS FLOAT64), 0) AS paid_to_date_ars,
    inv.document_status,
    inv.cancelled
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw` inv
  WHERE inv.cancelled = 'tNO'  -- No contamos facturas anuladas
    AND inv.doc_date IS NOT NULL
),
clientes_app AS (
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(
      JSON_VALUE(data, '$.assignedVendor')
      IGNORE NULLS
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS assigned_vendor
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
),
enriquecido AS (
  SELECT
    ca.assigned_vendor,
    f.anio,
    f.mes,
    f.doc_total_ars,
    f.paid_to_date_ars,
    -- Deuda solo cuenta facturas abiertas con saldo real > 0.
    -- Si esta cerrada, el saldo es 0 (aunque el saldo calculado
    -- pueda tener redondeo residual).
    CASE
      WHEN f.document_status = 'bost_Open'
       AND (f.doc_total_ars - f.paid_to_date_ars) > 0.01
      THEN (f.doc_total_ars - f.paid_to_date_ars)
      ELSE 0
    END AS saldo_pendiente_ars
  FROM facturas f
  INNER JOIN clientes_app ca USING (card_code)
  WHERE ca.assigned_vendor IN (
    -- 2026-09-09: agregado PACHI. MARTIN se mantiene para historico.
    'GONZALO DE LA ROSA', 'MAURICIO GIL', 'IOANNIS PALKOUDAKIS',
    'SANTIAGO ESTEBAN', 'FEDERICO CASTELANELLI', 'MARTIN BOIERO', 'PACHI',
    'JONATHAN'  -- 2026-12-22
  )
)
SELECT
  assigned_vendor,
  anio,
  mes,
  COUNT(*) AS facturas_emitidas,
  ROUND(SUM(doc_total_ars), 2) AS facturado_ars,
  ROUND(SUM(paid_to_date_ars), 2) AS cobrado_ars,
  ROUND(SUM(saldo_pendiente_ars), 2) AS deuda_ars,
  CURRENT_TIMESTAMP() AS _sync_timestamp
FROM enriquecido
GROUP BY assigned_vendor, anio, mes;
