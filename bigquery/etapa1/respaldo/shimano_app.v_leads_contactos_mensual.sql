-- Respaldo etapa 1: definición de producción al 23/12/2026 (INFORMATION_SCHEMA.VIEWS).
-- Volver a crearla tal cual: bigquery/etapa1/baja.py volver
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_leads_contactos_mensual`
AS WITH events AS (
  SELECT
    document_id,
    timestamp,
    JSON_VALUE(data, '$.leadEstado') AS estado_new
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_changelog`
),
vendor_actual AS (
  SELECT
    document_id,
    IFNULL(NULLIF(JSON_VALUE(data, '$.assignedVendor'), ''), '(SIN ASIGNAR)') AS assigned_vendor,
    JSON_VALUE(data, '$.cardCodeSap') AS card_actual
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.status') = 'approved'
    AND (JSON_VALUE(data, '$.assignedVendor') IS NULL
         OR NOT STARTS_WITH(JSON_VALUE(data, '$.assignedVendor'), 'ADMIN_'))
),
contactos AS (
  SELECT DISTINCT
    DATE_TRUNC(DATE(e.timestamp), MONTH) AS mes,
    e.document_id,
    e.estado_new AS tipo_contacto
  FROM events e
  WHERE e.estado_new IN ('contactado_con_doc', 'contactado_sin_doc')
),
contactos_con_vendor AS (
  SELECT c.mes, c.document_id, c.tipo_contacto, v.assigned_vendor,
    (v.card_actual IS NOT NULL AND v.card_actual != '') AS es_sap_hoy
  FROM contactos c
  INNER JOIN vendor_actual v USING(document_id)
),
por_mes_vendor AS (
  SELECT
    mes,
    assigned_vendor,
    COUNT(DISTINCT IF(tipo_contacto='contactado_con_doc', document_id, NULL)) AS leads_contactados_con_doc_mes,
    COUNT(DISTINCT IF(tipo_contacto='contactado_sin_doc', document_id, NULL)) AS leads_contactados_sin_doc_mes,
    COUNT(DISTINCT document_id) AS leads_contactados_total_mes,
    COUNT(DISTINCT IF(es_sap_hoy, document_id, NULL)) AS leads_convertidos_ever
  FROM contactos_con_vendor
  GROUP BY mes, assigned_vendor
)
SELECT
  mes,
  assigned_vendor,
  leads_contactados_con_doc_mes,
  leads_contactados_sin_doc_mes,
  leads_contactados_total_mes,
  leads_convertidos_ever,
  SAFE_DIVIDE(leads_convertidos_ever, leads_contactados_total_mes) AS pct_conversion_ever
FROM por_mes_vendor
ORDER BY mes DESC, leads_contactados_total_mes DESC
;
