-- Respaldo etapa 1: definición de producción al 23/12/2026 (INFORMATION_SCHEMA.VIEWS).
-- Volver a crearla tal cual: bigquery/etapa1/baja.py volver
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_deuda_por_vendedor`
AS WITH facturas_abiertas AS (
  SELECT
    inv.card_code,
    inv.doc_entry,
    inv.doc_num,
    inv.doc_date,
    inv.doc_due_date,
    SAFE_CAST(inv.doc_total AS FLOAT64) - COALESCE(SAFE_CAST(inv.paid_to_date AS FLOAT64), 0) AS saldo_ars,
    inv._sync_timestamp
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw` inv
  WHERE inv.document_status = 'bost_Open'
    AND inv.cancelled = 'tNO'
    AND SAFE_CAST(inv.doc_total AS FLOAT64) - COALESCE(SAFE_CAST(inv.paid_to_date AS FLOAT64), 0) > 0.01
),
clientes_app AS (
  -- Mapeo cardCode -> assignedVendor desde client_applications.
  -- Un mismo cardCode puede existir en varios docs (raro pero puede pasar).
  -- ARRAY_AGG + LIMIT 1 para deduplicar tomando el primero.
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
    fa.card_code,
    fa.doc_entry,
    fa.doc_num,
    fa.doc_date,
    fa.doc_due_date,
    fa.saldo_ars,
    fa._sync_timestamp,
    ca.assigned_vendor
  FROM facturas_abiertas fa
  INNER JOIN clientes_app ca USING (card_code)
  WHERE ca.assigned_vendor IS NOT NULL
    AND ca.assigned_vendor != ''
    AND ca.assigned_vendor IN (
      -- 2026-09-09: agregado PACHI. MARTIN se mantiene para historico.
      'GONZALO DE LA ROSA', 'MAURICIO GIL', 'IOANNIS PALKOUDAKIS',
      'SANTIAGO ESTEBAN', 'FEDERICO CASTELANELLI', 'MARTIN BOIERO',  -- PACHI removido 2026-09-11 (Diego)
      'JONATHAN'  -- 2026-12-22
    )
)
SELECT
  assigned_vendor,
  COUNT(*) AS facturas_pendientes,
  COUNT(DISTINCT card_code) AS clientes_con_deuda,
  ROUND(SUM(saldo_ars), 2) AS deuda_total_ars,
  -- 2026-09-09 v2 (BI feedback): timezone AR (refresh de noche AR con UTC quedaba +1d).
  ROUND(SUM(CASE WHEN doc_due_date < CURRENT_DATE('America/Argentina/Buenos_Aires') THEN saldo_ars ELSE 0 END), 2) AS deuda_vencida_ars,
  ROUND(SUM(CASE WHEN doc_due_date >= CURRENT_DATE('America/Argentina/Buenos_Aires') THEN saldo_ars ELSE 0 END), 2) AS deuda_al_dia_ars,
  MIN(doc_due_date) AS proxima_vencimiento,
  MAX(_sync_timestamp) AS _sync_timestamp
FROM enriquecido
GROUP BY assigned_vendor
;
