-- Control de map_cliente_vendedor. Todo tiene que dar 0, menos las columnas informar_*.
-- Cada división se comprueba por otro camino que el de la tabla: Bike por el código de SAP que
-- dim_vendedor le da a la persona, y Pesca por v_cliente_vendedor_app, la vista que hoy se usa.
WITH m AS (SELECT * FROM `app-vendedores-shimano.shimano_model.map_cliente_vendedor`),
al AS (SELECT * FROM `app-vendedores-shimano.shimano_model.map_vendedor_alias`),
v AS (SELECT vendedor_key, codigo_sap FROM `app-vendedores-shimano.shimano_model.dim_vendedor`),
bp AS (
  SELECT UPPER(TRIM(b.card_code)) AS card_code, b.u_division, IFNULL(b.sales_person_code, -1) AS codigo,
    STARTS_WITH(UPPER(TRIM(b.card_code)), 'EMPL') AS es_empl, g.card_code IS NOT NULL AS es_grupo
  FROM `app-vendedores-shimano.shimano_app.sap_bp_raw` b
  LEFT JOIN `app-vendedores-shimano.shimano_app.dim_intercompany` g ON g.card_code = UPPER(TRIM(b.card_code))
),
-- Filas que tiene que haber: división 1 solo Bike, 2 solo Pesca, 3 las dos.
esperadas AS (
  SELECT card_code, 'PESCA' AS division FROM bp WHERE u_division IN ('2', '3')
  UNION ALL SELECT card_code, 'BIKE' FROM bp WHERE u_division IN ('1', '3')
),
-- En esa vista gana el maestro; en la app, el alta. Por eso se mira primero el vendedor del alta.
hoy AS (
  SELECT UPPER(TRIM(h.card_code_sap)) AS card_code, COALESCE(a.vendedor_key, h.vendedor_key) AS vendedor_app
  FROM `app-vendedores-shimano.shimano_app.v_cliente_vendedor_app` h
  LEFT JOIN al a ON a.alias = UPPER(TRIM(h._raw_app_assigned_vendor))
),
j AS (
  SELECT bp.*, m.division, m.vendedor_key, m.origen, v.codigo_sap, IFNULL(hoy.vendedor_app, 'SIN_ASIGNAR') AS vendedor_app,
    NOT bp.es_empl AND NOT bp.es_grupo AND m.origen != 'decision_manual' AS por_regla
  FROM bp JOIN m USING (card_code)
  LEFT JOIN v USING (vendedor_key)
  LEFT JOIN hoy USING (card_code)
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT CONCAT(card_code, '|', division)) FROM m) AS repetidos,
  (SELECT COUNT(*) FROM esperadas e FULL OUTER JOIN m ON m.card_code = e.card_code AND m.division = e.division
    WHERE e.card_code IS NULL OR m.card_code IS NULL) AS filas_distintas,
  (SELECT COUNT(*) FROM m LEFT JOIN v USING (vendedor_key) WHERE v.vendedor_key IS NULL) AS vendedor_inexistente,
  -- Regla 11 y regla 6.
  COUNTIF(origen != 'decision_manual' AND es_empl AND NOT es_grupo AND vendedor_key != 'EMPLEADO') AS empleados_mal,
  COUNTIF(origen != 'decision_manual' AND es_grupo AND vendedor_key != 'EMPRESA_DEL_GRUPO') AS grupo_mal,
  -- Regla 10, Bike: el código de la persona es el de SAP; 19 y -1 no son nadie.
  COUNTIF(por_regla AND division = 'BIKE' AND (origen != 'sap' OR IF(codigo IN (19, -1),
    vendedor_key != IF(u_division = '3', 'A_DEFINIR', 'SIN_ASIGNAR'), codigo_sap IS DISTINCT FROM codigo))) AS bike_mal,
  -- Regla 10, Pesca: el vendedor de la app.
  COUNTIF(por_regla AND division = 'PESCA' AND (NOT STARTS_WITH(origen, 'app_')
    OR vendedor_key != IF(u_division = '3' AND vendedor_app = 'SIN_ASIGNAR', 'A_DEFINIR', vendedor_app))) AS pesca_mal,
  COUNTIF(vendedor_key = 'A_DEFINIR') AS informar_a_definir,
  COUNTIF(origen = 'decision_manual') AS informar_decididos_a_mano
FROM j
