-- Una fila por cliente y división: BIKE (división 1), PESCA (división 2) o las dos (división 3).
-- Primera condición que se cumple:
--   1. decisión a mano;  2. empresa del grupo;  3. cuenta EMPL (regla 11);
--   4. PESCA: la app, primero el alta aprobada y después el maestro (regla 10);
--   5. BIKE: SAP (regla 10).
-- División 3 (decidido el 25/12/2026): cada mitad sigue su regla; si no da un vendedor, A_DEFINIR.
WITH sap AS (
  SELECT UPPER(TRIM(card_code)) AS card_code, u_division AS division,
    CONCAT('SAP_', IFNULL(sales_person_code, -1)) AS clave_sap
  FROM `app-vendedores-shimano.shimano_app.sap_bp_raw`
  WHERE NULLIF(TRIM(card_code), '') IS NOT NULL
),
alias AS (SELECT alias, vendedor_key FROM `app-vendedores-shimano.shimano_model.map_vendedor_alias`),
alta AS (
  SELECT UPPER(TRIM(JSON_VALUE(data, '$.cardCodeSap'))) AS card_code,
    ARRAY_AGG(UPPER(TRIM(JSON_VALUE(data, '$.assignedVendor'))) ORDER BY document_id LIMIT 1)[OFFSET(0)] AS vendedor
  FROM `app-vendedores-shimano.shimano_stg.app_altas`
  WHERE JSON_VALUE(data, '$.status') = 'approved'
    AND NULLIF(TRIM(JSON_VALUE(data, '$.cardCodeSap')), '') IS NOT NULL
    AND NULLIF(TRIM(JSON_VALUE(data, '$.assignedVendor')), '') IS NOT NULL
  GROUP BY 1
),
maestro AS (
  SELECT UPPER(TRIM(JSON_VALUE(data, '$.sapCardCode'))) AS card_code,
    ARRAY_AGG(UPPER(TRIM(JSON_VALUE(data, '$.vendor'))) ORDER BY document_id LIMIT 1)[OFFSET(0)] AS vendedor
  FROM `app-vendedores-shimano.shimano_stg.app_clientes`
  WHERE NOT borrado
    AND NULLIF(TRIM(JSON_VALUE(data, '$.sapCardCode')), '') IS NOT NULL
    AND NULLIF(TRIM(JSON_VALUE(data, '$.vendor')), '') IS NOT NULL
  GROUP BY 1
),
candidatos AS (
  SELECT s.card_code, s.division AS division_cliente, dv AS division,
    d.vendedor_key AS por_decision,
    g.card_code IS NOT NULL AS es_grupo,
    aa.vendedor_key AS por_alta,
    am.vendedor_key AS por_maestro,
    COALESCE(aa.vendedor_key, am.vendedor_key, 'SIN_ASIGNAR') AS por_app,
    COALESCE(sa.vendedor_key, s.clave_sap) AS por_sap
  FROM sap s
  CROSS JOIN UNNEST(CASE s.division WHEN '1' THEN ['BIKE'] WHEN '2' THEN ['PESCA'] ELSE ['PESCA', 'BIKE'] END) AS dv
  LEFT JOIN `app-vendedores-shimano.shimano_model.map_cliente_vendedor_decision` d
    ON UPPER(TRIM(d.card_code)) = s.card_code AND d.division = dv
  LEFT JOIN `app-vendedores-shimano.shimano_app.dim_intercompany` g ON g.card_code = s.card_code
  LEFT JOIN alta ON alta.card_code = s.card_code
  LEFT JOIN alias aa ON aa.alias = alta.vendedor
  LEFT JOIN maestro ON maestro.card_code = s.card_code
  LEFT JOIN alias am ON am.alias = maestro.vendedor
  LEFT JOIN alias sa ON sa.alias = s.clave_sap
)
SELECT
  card_code,
  division,
  CASE
    WHEN por_decision IS NOT NULL THEN por_decision
    WHEN es_grupo THEN 'EMPRESA_DEL_GRUPO'
    WHEN STARTS_WITH(card_code, 'EMPL') THEN 'EMPLEADO'
    WHEN division_cliente NOT IN ('1', '2') AND IF(division = 'PESCA', por_app, por_sap) = 'SIN_ASIGNAR' THEN 'A_DEFINIR'
    WHEN division = 'PESCA' THEN por_app
    ELSE por_sap
  END AS vendedor_key,
  CASE
    WHEN por_decision IS NOT NULL THEN 'decision_manual'
    WHEN es_grupo THEN 'empresa_del_grupo'
    WHEN STARTS_WITH(card_code, 'EMPL') THEN 'cuenta_empleado'
    WHEN division = 'BIKE' THEN 'sap'
    WHEN por_alta IS NOT NULL THEN 'app_alta'
    WHEN por_maestro IS NOT NULL THEN 'app_maestro'
    ELSE 'app_sin_dato'
  END AS origen
FROM candidatos
