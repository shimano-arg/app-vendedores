-- Control de map_cliente_vendedor. Todo tiene que dar 0, menos las columnas informar_*.
-- Cada división se comprueba por otro camino que el de la tabla: Bike por el código de SAP que
-- dim_vendedor le da a la persona, y Pesca por v_cliente_vendedor_app, la vista que hoy se usa.
WITH m AS (SELECT * FROM `app-vendedores-shimano.shimano_model.map_cliente_vendedor`),
al AS (SELECT * FROM `app-vendedores-shimano.shimano_model.map_vendedor_alias`),
v AS (SELECT vendedor_key, codigo_sap FROM `app-vendedores-shimano.shimano_model.dim_vendedor`),
bp AS (
  SELECT UPPER(TRIM(b.card_code)) AS card_code, b.u_division AS division, IFNULL(b.sales_person_code, -1) AS codigo,
    STARTS_WITH(UPPER(TRIM(b.card_code)), 'EMPL') AS es_empl, g.card_code IS NOT NULL AS es_grupo
  FROM `app-vendedores-shimano.shimano_app.sap_bp_raw` b
  LEFT JOIN `app-vendedores-shimano.shimano_app.dim_intercompany` g ON g.card_code = UPPER(TRIM(b.card_code))
),
-- En esa vista gana el maestro; en la app, el alta. Por eso se mira primero el vendedor del alta.
hoy AS (
  SELECT UPPER(TRIM(h.card_code_sap)) AS card_code, COALESCE(a.vendedor_key, h.vendedor_key) AS vendedor_app
  FROM `app-vendedores-shimano.shimano_app.v_cliente_vendedor_app` h
  LEFT JOIN al a ON a.alias = UPPER(TRIM(h._raw_app_assigned_vendor))
),
j AS (
  SELECT bp.*, m.vendedor_key, m.origen, v.codigo_sap, IFNULL(hoy.vendedor_app, 'SIN_ASIGNAR') AS vendedor_app,
    va.codigo_sap AS codigo_app,
    NOT bp.es_empl AND NOT bp.es_grupo AND m.origen != 'decision_manual' AS por_regla
  FROM bp JOIN m USING (card_code)
  LEFT JOIN v USING (vendedor_key)
  LEFT JOIN hoy USING (card_code)
  LEFT JOIN v va ON va.vendedor_key = hoy.vendedor_app
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT card_code) FROM m) AS repetidos,
  (SELECT COUNT(*) FROM bp FULL OUTER JOIN m USING (card_code)
    WHERE bp.division IS NULL OR m.origen IS NULL) AS clientes_distintos,
  (SELECT COUNT(*) FROM m LEFT JOIN v USING (vendedor_key) WHERE v.vendedor_key IS NULL) AS vendedor_inexistente,
  -- Regla 11 y regla 6.
  COUNTIF(origen != 'decision_manual' AND es_empl AND NOT es_grupo AND vendedor_key != 'EMPLEADO') AS empleados_mal,
  COUNTIF(origen != 'decision_manual' AND es_grupo AND vendedor_key != 'EMPRESA_DEL_GRUPO') AS grupo_mal,
  -- Regla 10, Bike: el código de la persona es el de SAP; 19 y -1 quedan sin asignar.
  COUNTIF(por_regla AND division = '1' AND (origen != 'sap' OR IF(codigo IN (19, -1),
    vendedor_key != 'SIN_ASIGNAR', codigo_sap IS DISTINCT FROM codigo))) AS bike_mal,
  -- Regla 10, Pesca: el vendedor de la app.
  COUNTIF(por_regla AND division = '2' AND (NOT STARTS_WITH(origen, 'app_') OR origen = 'app_y_sap'
    OR vendedor_key != vendedor_app)) AS pesca_mal,
  -- División 3: solo se asigna si la app y SAP dicen la misma persona.
  COUNTIF(por_regla AND division = '3' AND vendedor_key != 'A_DEFINIR'
    AND (vendedor_key != vendedor_app OR codigo_sap IS DISTINCT FROM codigo)) AS division_3_asignada_mal,
  COUNTIF(division NOT IN ('1', '2', '3') OR division IS NULL) AS division_desconocida,
  COUNTIF(vendedor_key = 'A_DEFINIR') AS informar_a_definir,
  -- Coinciden en el código pero no en la persona: dos personas comparten el código.
  COUNTIF(vendedor_key = 'A_DEFINIR' AND codigo_app = codigo) AS informar_a_definir_por_codigo_compartido
FROM j
