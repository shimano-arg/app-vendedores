-- Una clave por persona: la de la app si la usa y, si no, SAP_<código>.
WITH alias_sap AS (
  SELECT vendedor_key, SAFE_CAST(SUBSTR(alias, 5) AS INT64) AS codigo_sap
  FROM `app-vendedores-shimano.shimano_model.map_vendedor_alias`
  WHERE STARTS_WITH(alias, 'SAP_')
),
app AS (
  SELECT v.vendedor_key, v.nombre, v.tipo, v.region, v.email,
    -- Quien comparte el código de otro lo toma de esa persona.
    COALESCE(a.codigo_sap, c.codigo_sap) AS codigo_sap,
    v.comparte_slp_con AS comparte_codigo_con,
    v.vendedor_key != 'MARTIN_BOIERO' AS activo,
    'app' AS origen
  FROM `app-vendedores-shimano.shimano_app.vendedores_dim` v
  LEFT JOIN alias_sap a ON a.vendedor_key = v.vendedor_key
  LEFT JOIN alias_sap c ON c.vendedor_key = v.comparte_slp_con
  WHERE v.vendedor_key != 'SIN_ASIGNAR'
),
sap AS (
  SELECT CONCAT('SAP_', p.sales_person_code) AS vendedor_key, p.sales_person_name AS nombre,
    CAST(NULL AS STRING) AS tipo, CAST(NULL AS STRING) AS region, CAST(NULL AS STRING) AS email,
    p.sales_person_code AS codigo_sap, CAST(NULL AS STRING) AS comparte_codigo_con,
    p.active = 'tYES' AS activo, 'sap' AS origen
  FROM `app-vendedores-shimano.shimano_app.sap_sales_persons_raw` p
  LEFT JOIN alias_sap a ON a.codigo_sap = p.sales_person_code
  WHERE p.sales_person_code IS NOT NULL AND a.codigo_sap IS NULL
),
grupos AS (
  SELECT vendedor_key, nombre, CAST(NULL AS STRING) AS tipo, CAST(NULL AS STRING) AS region,
    CAST(NULL AS STRING) AS email, CAST(NULL AS INT64) AS codigo_sap,
    CAST(NULL AS STRING) AS comparte_codigo_con, TRUE AS activo, 'grupo' AS origen
  FROM UNNEST([
    STRUCT('SIN_ASIGNAR' AS vendedor_key, 'Sin asignar' AS nombre),
    ('A_DEFINIR', 'A definir'),
    ('EMPLEADO', 'Empleado'),
    ('EMPRESA_DEL_GRUPO', 'Empresa del grupo')
  ])
)
SELECT * FROM app
UNION ALL SELECT * FROM sap
UNION ALL SELECT * FROM grupos
