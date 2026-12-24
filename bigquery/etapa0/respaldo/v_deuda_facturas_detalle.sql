CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_deuda_facturas_detalle`
AS WITH tc_last AS (SELECT tasa_usd_ars FROM `app-vendedores-shimano.shimano_app.v_dim_tipo_cambio_ffill` WHERE fecha = CURRENT_DATE()) SELECT src.*,   COALESCE(va.vendedor_key, 'SIN_ASIGNAR') AS vendedor_key,   src.card_code AS cliente_key,   tc.tasa_usd_ars AS tc_usd,   SAFE_DIVIDE(src.doc_total_ars,     tc.tasa_usd_ars) AS doc_total_usd,   SAFE_DIVIDE(src.paid_to_date_ars,  tc.tasa_usd_ars) AS paid_to_date_usd,   SAFE_DIVIDE(src.saldo_ars,         tc.tasa_usd_ars) AS saldo_usd FROM (WITH facturas_abiertas AS (
  SELECT
    inv.card_code,
    inv.card_name AS card_name_sap,
    inv.doc_entry,
    inv.doc_num,
    inv.doc_date,
    inv.doc_due_date,
    SAFE_CAST(inv.doc_total AS FLOAT64) AS doc_total_ars,
    COALESCE(SAFE_CAST(inv.paid_to_date AS FLOAT64), 0) AS paid_to_date_ars,
    SAFE_CAST(inv.doc_total AS FLOAT64) - COALESCE(SAFE_CAST(inv.paid_to_date AS FLOAT64), 0) AS saldo_ars,
    inv.sales_person_code AS sap_sales_person_code,
    inv._sync_timestamp
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw` inv
  WHERE inv.document_status = 'bost_Open'
    AND inv.cancelled = 'tNO'
    AND SAFE_CAST(inv.doc_total AS FLOAT64) - COALESCE(SAFE_CAST(inv.paid_to_date AS FLOAT64), 0) > 0.01
),
clientes_app AS (
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(
      STRUCT(
        JSON_VALUE(data, '$.assignedVendor') AS assigned_vendor,
        JSON_VALUE(data, '$.comercio') AS comercio,
        JSON_VALUE(data, '$.fantasia') AS fantasia
      )
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS info
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
)
SELECT
  ca.info.assigned_vendor AS assigned_vendor,
  fa.card_code,
  COALESCE(NULLIF(ca.info.fantasia, ''), ca.info.comercio, fa.card_name_sap) AS cliente_display,
  ca.info.comercio AS cliente_titular,
  ca.info.fantasia AS cliente_fantasia,
  fa.doc_num,
  fa.doc_entry,
  fa.doc_date,
  fa.doc_due_date,
  -- 2026-09-09 v2 (BI feedback): timezone AR.
  DATE_DIFF(CURRENT_DATE('America/Argentina/Buenos_Aires'), fa.doc_due_date, DAY) AS dias_vencido,
  fa.doc_total_ars,
  fa.paid_to_date_ars,
  ROUND(fa.saldo_ars, 2) AS saldo_ars,
  CASE
    WHEN fa.doc_due_date < CURRENT_DATE('America/Argentina/Buenos_Aires') THEN 'VENCIDA'
    ELSE 'AL DIA'
  END AS estado,
  fa.sap_sales_person_code,
  fa._sync_timestamp
FROM facturas_abiertas fa
INNER JOIN clientes_app ca USING (card_code)
WHERE ca.info.assigned_vendor IN (
  -- 2026-09-11: PACHI removido (Diego: no es empleado Shimano). MARTIN se
  -- mantiene para historico.
  'GONZALO DE LA ROSA', 'MAURICIO GIL', 'IOANNIS PALKOUDAKIS',
  'SANTIAGO ESTEBAN', 'FEDERICO CASTELANELLI', 'MARTIN BOIERO'
)) src LEFT JOIN `app-vendedores-shimano.shimano_app.vendedor_aliases` va ON va.alias = UPPER(TRIM(src.assigned_vendor)) CROSS JOIN tc_last tc;
