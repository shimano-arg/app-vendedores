-- Un cliente por código de SAP. El vendedor llega de map_cliente_vendedor.
-- División 3 tiene un vendedor de Pesca y otro de Bike: si son distintos, vendedor_key es A_DEFINIR y las
-- ventas usan vendedor_pesca_key o vendedor_bike_key según el artículo. La zona es de Pesca.
-- Provincia: el alta de la app, después el maestro de la app y por último SAP; gana la primera que
-- map_provincia_alias reconoce. La zona usa además la localidad y el código postal de SAP.
WITH alias AS (
  SELECT a.alias, a.provincia_codigo, g.provincia, g.region
  FROM `app-vendedores-shimano.shimano_model.map_provincia_alias` a
  JOIN `app-vendedores-shimano.shimano_model.dim_geografia` g USING (provincia_codigo)
),
alta AS (
  SELECT UPPER(TRIM(JSON_VALUE(data, '$.cardCodeSap'))) AS card_code,
    NULLIF(TRIM(JSON_VALUE(data, '$.provincia')), '') AS provincia,
    NULLIF(TRIM(JSON_VALUE(data, '$.localidadFinal')), '') AS localidad,
    NULLIF(TRIM(JSON_VALUE(data, '$.cuit')), '') AS cuit,
    SAFE_CAST(JSON_VALUE(data, '$.lat') AS FLOAT64) AS lat,
    SAFE_CAST(JSON_VALUE(data, '$.lng') AS FLOAT64) AS lng
  FROM `app-vendedores-shimano.shimano_stg.app_altas`
  WHERE JSON_VALUE(data, '$.status') = 'approved'
    AND NULLIF(TRIM(JSON_VALUE(data, '$.cardCodeSap')), '') IS NOT NULL
  QUALIFY ROW_NUMBER() OVER (PARTITION BY card_code ORDER BY document_id) = 1
),
maestro AS (
  SELECT UPPER(TRIM(JSON_VALUE(data, '$.sapCardCode'))) AS card_code,
    NULLIF(TRIM(JSON_VALUE(data, '$.provincia')), '') AS provincia,
    NULLIF(TRIM(JSON_VALUE(data, '$.cliTipo')), '') AS tipo_cliente,
    NULLIF(TRIM(JSON_VALUE(data, '$.defaultDelivery.tipo')), '') AS tipo_entrega,
    SAFE_CAST(SUBSTR(JSON_VALUE(data, '$.lastVisit.fecha'), 1, 10) AS DATE) AS ultima_visita_fecha,
    JSON_VALUE(data, '$.lastVisit.fidelidad') AS ultima_visita_fidelidad,
    SAFE_CAST(JSON_VALUE(data, '$.creditoCheque') AS NUMERIC) AS credito_cheque_ars
  FROM `app-vendedores-shimano.shimano_stg.app_clientes`
  WHERE NOT borrado AND NULLIF(TRIM(JSON_VALUE(data, '$.sapCardCode')), '') IS NOT NULL
  QUALIFY ROW_NUMBER() OVER (PARTITION BY card_code ORDER BY document_id) = 1
),
vendedor AS (
  SELECT card_code,
    MAX(IF(division = 'PESCA', vendedor_key, NULL)) AS vendedor_pesca_key,
    MAX(IF(division = 'BIKE', vendedor_key, NULL)) AS vendedor_bike_key,
    IF(COUNT(DISTINCT vendedor_key) = 1, MAX(vendedor_key), 'A_DEFINIR') AS vendedor_key,
    IF(COUNT(DISTINCT vendedor_key) = 1, MAX(origen), 'dos_vendedores') AS vendedor_origen
  FROM `app-vendedores-shimano.shimano_model.map_cliente_vendedor`
  GROUP BY card_code
),
sap AS (
  SELECT UPPER(TRIM(card_code)) AS card_code, card_name, u_division, valid, frozen, state,
    NULLIF(TRIM(city), '') AS localidad,
    SAFE_CAST(REGEXP_EXTRACT(zip_code, r'\d{4}') AS INT64) AS codigo_postal
  FROM `app-vendedores-shimano.shimano_app.sap_bp_raw`
  WHERE NULLIF(TRIM(card_code), '') IS NOT NULL
),
base AS (
  SELECT s.*, m.vendedor_key, m.vendedor_origen, m.vendedor_pesca_key, m.vendedor_bike_key,
    COALESCE(pa.provincia_codigo, pm.provincia_codigo, ps.provincia_codigo) AS provincia_codigo,
    COALESCE(pa.provincia, pm.provincia, ps.provincia) AS provincia,
    COALESCE(pa.region, pm.region, ps.region) AS region,
    REGEXP_REPLACE(NORMALIZE(UPPER(COALESCE(s.localidad, alta.localidad, '')), NFD), r'\p{Mn}', '') AS loc,
    alta.cuit, alta.lat, alta.lng,
    maestro.tipo_cliente, maestro.tipo_entrega, maestro.ultima_visita_fecha,
    maestro.ultima_visita_fidelidad, maestro.credito_cheque_ars
  FROM sap s
  JOIN vendedor m USING (card_code)
  LEFT JOIN alta USING (card_code)
  LEFT JOIN maestro USING (card_code)
  LEFT JOIN alias pa ON pa.alias = REGEXP_REPLACE(NORMALIZE(UPPER(alta.provincia), NFD), r'\p{Mn}', '')
  LEFT JOIN alias pm ON pm.alias = REGEXP_REPLACE(NORMALIZE(UPPER(maestro.provincia), NFD), r'\p{Mn}', '')
  LEFT JOIN alias ps ON ps.alias = REGEXP_REPLACE(NORMALIZE(UPPER(TRIM(s.state)), NFD), r'\p{Mn}', '')
),
zona AS (
  SELECT b.card_code, r.zona, r.subzona, r.zona_vendedor, r.orden_zona
  FROM base b
  JOIN `app-vendedores-shimano.shimano_model.map_zona_regla` r
    ON (r.card_code IS NULL OR r.card_code = b.card_code)
    AND (r.provincia_codigo IS NULL OR r.provincia_codigo = b.provincia_codigo)
    AND (r.vendedor_key IS NULL OR r.vendedor_key = COALESCE(b.vendedor_pesca_key, b.vendedor_bike_key))
    AND (r.patron_localidad IS NULL OR REGEXP_CONTAINS(b.loc, r.patron_localidad))
    AND (r.cp_desde IS NULL OR b.codigo_postal BETWEEN r.cp_desde AND r.cp_hasta)
  QUALIFY ROW_NUMBER() OVER (PARTITION BY b.card_code ORDER BY r.prioridad) = 1
)
SELECT
  b.card_code,
  b.card_name AS nombre,
  b.cuit,
  b.u_division AS division,
  b.u_division IN ('2', '3') AS es_pesca,
  b.u_division IN ('1', '3') AS es_bike,
  -- No sale del vendedor: una decisión a mano no puede sacar a una empresa del grupo (regla 6).
  g.card_code IS NOT NULL AS es_intercompany,
  STARTS_WITH(b.card_code, 'EMPL') OR b.vendedor_key = 'EMPLEADO' AS es_empleado,
  b.vendedor_key,
  b.vendedor_origen,
  b.vendedor_pesca_key,
  b.vendedor_bike_key,
  b.provincia_codigo,
  b.provincia,
  b.region,
  b.localidad,
  b.codigo_postal,
  IFNULL(z.zona, 'Sin zona') AS zona,
  IFNULL(z.subzona, 'Sin zona') AS subzona,
  IFNULL(z.zona_vendedor, 'Sin zona') AS zona_vendedor,
  IFNULL(z.orden_zona, 7) AS orden_zona,
  b.tipo_cliente,
  b.tipo_entrega,
  b.ultima_visita_fecha,
  b.ultima_visita_fidelidad,
  b.credito_cheque_ars,
  b.lat,
  b.lng,
  b.valid,
  b.frozen,
  TRUE AS en_maestro
FROM base b
LEFT JOIN zona z USING (card_code)
LEFT JOIN `app-vendedores-shimano.shimano_app.dim_intercompany` g ON g.card_code = b.card_code
