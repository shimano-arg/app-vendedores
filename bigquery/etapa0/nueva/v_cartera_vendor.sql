CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_cartera_vendor`
AS WITH cartera AS (
  SELECT
    * EXCEPT (source_priority)
  FROM (
    -- Fuente PRIMARIA: client_applications (fuente real del negocio, misma
    -- que usa PBI via assigned_vendor_app). Cubre clientes con alta app +
    -- cardCodeSap asignado + assignedVendor seteado.
    -- v1382 (2026-10-21): el nombre del cliente en client_applications vive en
    --   `comercio` (razon social) o `fantasia`, NO en clientName. v1381 uso
    --   clientName -> todos los nombres NULL. COALESCE para fallback.
    --   Tambien localidadFinal como fallback de localidad (varias altas antiguas
    --   solo tienen localidadFinal normalizada).
    SELECT
      CAST(NULL AS STRING)                                 AS client_id,
      JSON_VALUE(ca.data, '$.cardCodeSap')                 AS card_code,
      COALESCE(
        JSON_VALUE(ca.data, '$.comercio'),
        JSON_VALUE(ca.data, '$.fantasia')
      )                                                    AS client_name,
      JSON_VALUE(ca.data, '$.provincia')                   AS province,
      COALESCE(
        JSON_VALUE(ca.data, '$.localidad'),
        JSON_VALUE(ca.data, '$.localidadFinal')
      )                                                    AS loc_name,
      JSON_VALUE(ca.data, '$.cliTipo')                     AS cli_tipo,
      CASE
        WHEN UPPER(TRIM(JSON_VALUE(ca.data, '$.assignedVendor'))) = 'MARTIN BOIERO' THEN 'PACHI'
        ELSE UPPER(TRIM(JSON_VALUE(ca.data, '$.assignedVendor')))
      END                                                  AS vendor_key,
      1                                                    AS source_priority
    FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest` ca
    WHERE JSON_VALUE(ca.data, '$.cardCodeSap') IS NOT NULL
      AND TRIM(JSON_VALUE(ca.data, '$.cardCodeSap')) != ''
      AND JSON_VALUE(ca.data, '$.assignedVendor') IS NOT NULL
      AND TRIM(JSON_VALUE(ca.data, '$.assignedVendor')) != ''

    UNION ALL

    -- Fuente FALLBACK: client_master.vendor (legacy clients sin doc en
    -- client_applications). Mantiene compat con v1283 para los clientes que
    -- ya funcionaban + agrega los que SOLO existen en master.
    SELECT
      cm.document_id                                       AS client_id,
      JSON_VALUE(cm.data, '$.sapCardCode')                 AS card_code,
      JSON_VALUE(cm.data, '$.clientName')                  AS client_name,
      JSON_VALUE(cm.data, '$.provincia')                   AS province,
      JSON_VALUE(cm.data, '$.localidad')                   AS loc_name,
      JSON_VALUE(cm.data, '$.cliTipo')                     AS cli_tipo,
      CASE
        WHEN UPPER(TRIM(JSON_VALUE(cm.data, '$.vendor'))) = 'MARTIN BOIERO' THEN 'PACHI'
        ELSE UPPER(TRIM(JSON_VALUE(cm.data, '$.vendor')))
      END                                                  AS vendor_key,
      2                                                    AS source_priority
    FROM `app-vendedores-shimano.shimano_app.client_master_raw_raw_latest` cm
    WHERE JSON_VALUE(cm.data, '$.sapCardCode') IS NOT NULL
      AND TRIM(JSON_VALUE(cm.data, '$.sapCardCode')) != ''
      AND JSON_VALUE(cm.data, '$.vendor') IS NOT NULL
      AND TRIM(JSON_VALUE(cm.data, '$.vendor')) != ''
  )
  -- Dedupe por card_code: si aparece en ambas fuentes, se queda con la de
  -- client_applications (priority=1) por ser la fuente REAL del negocio.
  QUALIFY ROW_NUMBER() OVER (PARTITION BY card_code ORDER BY source_priority) = 1
),
visitas_agg AS (
  -- Match por card_code (SAP). Visitas sin card_code (leads sin alta SAP) se
  -- descartan por diseno (spec linea 211).
  SELECT
    card_code,
    MAX(IF(interaction_type = 'visita',   fecha_visita, NULL)) AS ultima_visita_presencial,
    MAX(IF(interaction_type = 'contacto', fecha_visita, NULL)) AS ultimo_contacto
  FROM `app-vendedores-shimano.shimano_app.v_visitas_full`
  WHERE card_code IS NOT NULL
    AND TRIM(card_code) != ''
  GROUP BY card_code
),
compras_agg AS (
  -- SUM(importe_linea_ars) ya da neto porque CREDIT_NOTE viene con signo negativo.
  -- ultima_compra se limita a INVOICE para no mostrar una NC como "ultima compra".
  SELECT
    card_code,
    MAX(IF(doc_kind = 'INVOICE', doc_date, NULL)) AS ultima_compra,
    SUM(IF(doc_date >= DATE_SUB(CURRENT_DATE('America/Argentina/Buenos_Aires'), INTERVAL 12 MONTH),
           importe_linea_ars, 0)) AS facturado_12m
  FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas`
  WHERE card_code IS NOT NULL
  GROUP BY card_code
),
deuda_agg AS (
  SELECT
    card_code,
    SUM(saldo_ars) AS deuda_abierta
  -- 2026-12-22: neto. Las notas de credito vienen con saldo negativo y restan
  -- (antes `WHERE saldo_ars > 0` las dejaba afuera). Puede dar negativo: saldo
  -- a favor del cliente.
  FROM `app-vendedores-shimano.shimano_app.v_deuda_facturas_detalle`
  GROUP BY card_code
)
SELECT
  c.vendor_key,
  c.client_id,
  c.card_code,
  c.client_name,
  c.province,
  c.loc_name,
  c.cli_tipo,
  v.ultima_visita_presencial,
  v.ultimo_contacto,
  co.ultima_compra,
  COALESCE(co.facturado_12m, 0) AS facturado_12m,
  COALESCE(d.deuda_abierta, 0)  AS deuda_abierta,
  DATE_DIFF(CURRENT_DATE('America/Argentina/Buenos_Aires'), v.ultima_visita_presencial, DAY) AS dias_sin_visita_presencial,
  DATE_DIFF(CURRENT_DATE('America/Argentina/Buenos_Aires'), v.ultimo_contacto,          DAY) AS dias_sin_contacto,
  DATE_DIFF(CURRENT_DATE('America/Argentina/Buenos_Aires'), co.ultima_compra,           DAY) AS dias_sin_compra
FROM cartera c
LEFT JOIN visitas_agg v  ON v.card_code  = c.card_code
LEFT JOIN compras_agg co ON co.card_code = c.card_code
LEFT JOIN deuda_agg   d  ON d.card_code  = c.card_code;
