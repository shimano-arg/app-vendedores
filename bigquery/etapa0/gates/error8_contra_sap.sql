-- Error 8: control independiente. Saldo abierto de SAP calculado aparte
-- (facturas menos notas de crédito, sin empresas del grupo), cliente por cliente,
-- contra la versión arreglada (texto de nueva/, sin aplicar) y la de producción.
WITH sap AS (
  SELECT card_code, SUM(saldo) AS saldo FROM (
    SELECT card_code, doc_total - IFNULL(paid_to_date, 0) AS saldo
    FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw`
    WHERE document_status = 'bost_Open' AND cancelled = 'tNO' AND doc_total - IFNULL(paid_to_date, 0) > 0.01
    UNION ALL
    SELECT card_code, -(doc_total - IFNULL(paid_to_date, 0))
    FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw`
    WHERE document_status = 'bost_Open' AND cancelled = 'tNO' AND doc_total - IFNULL(paid_to_date, 0) > 0.01)
  WHERE card_code NOT IN (SELECT card_code FROM `app-vendedores-shimano.shimano_app.dim_intercompany` WHERE card_code IS NOT NULL)
  GROUP BY card_code),
arreglada AS (SELECT card_code, SUM(saldo_ars) AS saldo, COUNT(*) AS filas,
    COUNT(*) - COUNT(DISTINCT FORMAT('%t-%d', estado = 'NOTA DE CREDITO', doc_entry)) AS repetidas FROM (
WITH tc_last AS (SELECT tasa_usd_ars FROM `app-vendedores-shimano.shimano_app.v_dim_tipo_cambio_ffill` WHERE fecha = CURRENT_DATE()) SELECT src.*,   COALESCE(vo.vendedor_key_destino, va.vendedor_key, 'SIN_ASIGNAR') AS vendedor_key,   src.card_code AS cliente_key,   tc.tasa_usd_ars AS tc_usd,   SAFE_DIVIDE(src.doc_total_ars,     tc.tasa_usd_ars) AS doc_total_usd,   SAFE_DIVIDE(src.paid_to_date_ars,  tc.tasa_usd_ars) AS paid_to_date_usd,   SAFE_DIVIDE(src.saldo_ars,         tc.tasa_usd_ars) AS saldo_usd FROM (WITH facturas_abiertas AS (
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
    inv._sync_timestamp,
    FALSE AS es_nota_credito
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw` inv
  WHERE inv.document_status = 'bost_Open'
    AND inv.cancelled = 'tNO'
    AND SAFE_CAST(inv.doc_total AS FLOAT64) - COALESCE(SAFE_CAST(inv.paid_to_date AS FLOAT64), 0) > 0.01
),
-- Etapa 0, error 8: las notas de credito abiertas restan deuda. Van como filas
-- con montos negativos y estado 'NOTA DE CREDITO' (no cuentan como vencidas).
notas_credito_abiertas AS (
  SELECT
    nc.card_code,
    nc.card_name AS card_name_sap,
    nc.doc_entry,
    nc.doc_num,
    nc.doc_date,
    nc.doc_due_date,
    -SAFE_CAST(nc.doc_total AS FLOAT64) AS doc_total_ars,
    -COALESCE(SAFE_CAST(nc.paid_to_date AS FLOAT64), 0) AS paid_to_date_ars,
    -(SAFE_CAST(nc.doc_total AS FLOAT64) - COALESCE(SAFE_CAST(nc.paid_to_date AS FLOAT64), 0)) AS saldo_ars,
    nc.sales_person_code AS sap_sales_person_code,
    nc._sync_timestamp,
    TRUE AS es_nota_credito
  FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw` nc
  WHERE nc.document_status = 'bost_Open'
    AND nc.cancelled = 'tNO'
    AND SAFE_CAST(nc.doc_total AS FLOAT64) - COALESCE(SAFE_CAST(nc.paid_to_date AS FLOAT64), 0) > 0.01
),
documentos AS (
  SELECT * FROM facturas_abiertas
  UNION ALL
  SELECT * FROM notas_credito_abiertas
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
  d.card_code,
  COALESCE(NULLIF(ca.info.fantasia, ''), ca.info.comercio, d.card_name_sap) AS cliente_display,
  ca.info.comercio AS cliente_titular,
  ca.info.fantasia AS cliente_fantasia,
  d.doc_num,
  d.doc_entry,
  d.doc_date,
  d.doc_due_date,
  -- 2026-09-09 v2 (BI feedback): timezone AR.
  DATE_DIFF(CURRENT_DATE('America/Argentina/Buenos_Aires'), d.doc_due_date, DAY) AS dias_vencido,
  d.doc_total_ars,
  d.paid_to_date_ars,
  ROUND(d.saldo_ars, 2) AS saldo_ars,
  CASE
    WHEN d.es_nota_credito THEN 'NOTA DE CREDITO'
    WHEN d.doc_due_date < CURRENT_DATE('America/Argentina/Buenos_Aires') THEN 'VENCIDA'
    ELSE 'AL DIA'
  END AS estado,
  d.sap_sales_person_code,
  d._sync_timestamp
FROM documentos d
-- Etapa 0, error 8: antes INNER JOIN y una lista fija de vendedores (sin PACHI
-- ni DIEGO); ahora toda la deuda abierta, menos las empresas del grupo.
LEFT JOIN clientes_app ca USING (card_code)
WHERE NOT EXISTS (
  SELECT 1 FROM `app-vendedores-shimano.shimano_app.dim_intercompany` ic
  WHERE ic.card_code = d.card_code
)) src LEFT JOIN `app-vendedores-shimano.shimano_app.vendedor_aliases` va ON va.alias = UPPER(TRIM(src.assigned_vendor)) LEFT JOIN `app-vendedores-shimano.shimano_app.vendedor_overrides` vo ON vo.alias_origen = UPPER(TRIM(src.assigned_vendor)) AND src.doc_date BETWEEN vo.fecha_desde AND vo.fecha_hasta CROSS JOIN tc_last tc
) GROUP BY card_code),
produccion AS (SELECT card_code, SUM(saldo_ars) AS saldo FROM `app-vendedores-shimano.shimano_app.v_deuda_facturas_detalle` GROUP BY card_code),
j AS (SELECT card_code, s.saldo AS sap, a.saldo AS arreglada, p.saldo AS produccion, a.repetidas
      FROM sap s FULL JOIN arreglada a USING (card_code) LEFT JOIN produccion p USING (card_code))
SELECT COUNT(*) AS clientes,
  ROUND(SUM(sap)) AS saldo_sap, ROUND(SUM(arreglada)) AS saldo_arreglada, ROUND(SUM(produccion)) AS saldo_produccion,
  COUNTIF(ABS(IFNULL(sap, 0) - IFNULL(arreglada, 0)) > 1) AS clientes_con_diferencia_sap_vs_arreglada,
  IFNULL(SUM(repetidas), 0) AS filas_repetidas_arreglada
FROM j
