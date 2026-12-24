CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_dim_cliente`
AS WITH base AS (
  SELECT
    bp.card_code, bp.card_name AS cliente,
    UPPER(COALESCE(c360.provincia, prov.provincia, bp.state)) AS provincia_u,
    bp.city AS ciudad, bp.u_division AS division,
    cmv.cli_tipo, ca.assigned_vendor_app AS vendor_crm,
    cmv.default_delivery_tipo, cmv.last_visit_fecha, cmv.last_visit_fidelidad, cmv.credito_cheque_ars,
    c360.cuit, c360.lat, c360.lng, bp.valid, bp.frozen, TRUE AS en_maestro
  FROM `app-vendedores-shimano.shimano_app.sap_bp_raw` bp
  LEFT JOIN `app-vendedores-shimano.shimano_app.v_clientes_360_pbi` c360 ON c360.card_code_sap = bp.card_code
  LEFT JOIN `app-vendedores-shimano.shimano_app.v_provincia_cliente` prov ON prov.card_code = bp.card_code
  LEFT JOIN `app-vendedores-shimano.shimano_app.client_master_view` cmv ON cmv.doc_id = bp.card_code
  -- Etapa 0, error 4: vendedor con la misma regla que v_ventas_lineas (alta de la app por codigo SAP).
  LEFT JOIN (SELECT JSON_VALUE(data, '$.cardCodeSap') AS card_code, ARRAY_AGG(JSON_VALUE(data, '$.assignedVendor') IGNORE NULLS ORDER BY document_id LIMIT 1)[SAFE_OFFSET(0)] AS assigned_vendor_app FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest` WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL AND JSON_VALUE(data, '$.cardCodeSap') != '' GROUP BY card_code) ca ON ca.card_code = bp.card_code
),
resuelta AS (
  SELECT b.card_code, b.cliente, b.cuit, b.provincia_u AS provincia, g.region, b.ciudad, b.division,
    COALESCE(vo.vendedor_key_destino, va.vendedor_key, 'SIN_ASIGNAR') AS vendedor_key,
    b.cli_tipo, b.default_delivery_tipo, b.last_visit_fecha, b.last_visit_fidelidad, b.credito_cheque_ars,
    b.lat, b.lng, b.valid, b.frozen, b.en_maestro
  FROM base b
  LEFT JOIN `app-vendedores-shimano.shimano_app.v_dim_geografia` g ON g.provincia = b.provincia_u
  LEFT JOIN `app-vendedores-shimano.shimano_app.vendedor_aliases` va ON va.alias = UPPER(TRIM(b.vendor_crm))
  LEFT JOIN `app-vendedores-shimano.shimano_app.vendedor_overrides` vo ON vo.alias_origen = UPPER(TRIM(b.vendor_crm))
    AND CURRENT_DATE('America/Argentina/Buenos_Aires') BETWEEN vo.fecha_desde AND vo.fecha_hasta
),
cards_en_facts_sap AS (
  SELECT DISTINCT card_code AS cc FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas` WHERE card_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT card_code FROM `app-vendedores-shimano.shimano_app.v_facturas_sap` WHERE card_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT card_code FROM `app-vendedores-shimano.shimano_app.v_ofertas_lineas` WHERE card_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT card_code FROM `app-vendedores-shimano.shimano_app.v_ordenes_sap` WHERE card_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT card_code FROM `app-vendedores-shimano.shimano_app.v_remitos_lineas` WHERE card_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT card_code FROM `app-vendedores-shimano.shimano_app.v_cobros_factura` WHERE card_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT payment_card_code FROM `app-vendedores-shimano.shimano_app.v_cheques_recibidos` WHERE payment_card_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT card_code FROM `app-vendedores-shimano.shimano_app.v_rentabilidad_pesca` WHERE card_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT card_code FROM `app-vendedores-shimano.shimano_app.v_rentabilidad_bike` WHERE card_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT card_code FROM `app-vendedores-shimano.shimano_app.v_deuda_facturas_detalle` WHERE card_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT cliente_code FROM `app-vendedores-shimano.shimano_app.v_pedidos_lines` WHERE cliente_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT cliente_code FROM `app-vendedores-shimano.shimano_app.v_backorder` WHERE cliente_code IS NOT NULL
  UNION DISTINCT SELECT DISTINCT cliente_code FROM `app-vendedores-shimano.shimano_app.v_stock_asignado` WHERE cliente_code IS NOT NULL
),
huerfanos AS (
  SELECT f.cc AS card_code, 'SIN MAESTRO' AS cliente, CAST(NULL AS STRING) AS cuit, CAST(NULL AS STRING) AS provincia, CAST(NULL AS STRING) AS region,
    CAST(NULL AS STRING) AS ciudad, CAST(NULL AS STRING) AS division, 'SIN_ASIGNAR' AS vendedor_key, CAST(NULL AS STRING) AS cli_tipo,
    CAST(NULL AS STRING) AS default_delivery_tipo, CAST(NULL AS DATE) AS last_visit_fecha, CAST(NULL AS STRING) AS last_visit_fidelidad,
    CAST(NULL AS NUMERIC) AS credito_cheque_ars, CAST(NULL AS FLOAT64) AS lat, CAST(NULL AS FLOAT64) AS lng,
    CAST(NULL AS STRING) AS valid, CAST(NULL AS STRING) AS frozen, FALSE AS en_maestro
  FROM cards_en_facts_sap f
  LEFT JOIN resuelta r ON UPPER(TRIM(r.card_code)) = UPPER(TRIM(f.cc))
  WHERE r.card_code IS NULL
),
union_all AS (SELECT * FROM resuelta UNION ALL SELECT * FROM huerfanos)
SELECT * FROM union_all
QUALIFY ROW_NUMBER() OVER (
  PARTITION BY UPPER(TRIM(card_code))
  ORDER BY en_maestro DESC, card_code
) = 1;
