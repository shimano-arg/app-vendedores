-- Control de dim_geografia contra v_dim_geografia y los textos de provincia en uso. Todo tiene que dar 0.
WITH g AS (SELECT * FROM `app-vendedores-shimano.shimano_model.dim_geografia`),
a AS (SELECT * FROM `app-vendedores-shimano.shimano_model.map_provincia_alias`),
v AS (
  SELECT REGEXP_REPLACE(NORMALIZE(UPPER(TRIM(provincia)), NFD), r'\p{Mn}', '') AS alias, region
  FROM `app-vendedores-shimano.shimano_app.v_dim_geografia`
),
textos AS (
  SELECT state AS t FROM `app-vendedores-shimano.shimano_app.sap_bp_raw` WHERE country = 'AR'
  UNION DISTINCT SELECT JSON_VALUE(data, '$.provincia') FROM `app-vendedores-shimano.shimano_stg.app_altas`
  UNION DISTINCT SELECT JSON_VALUE(data, '$.provincia') FROM `app-vendedores-shimano.shimano_stg.app_clientes` WHERE NOT borrado
),
usados AS (
  SELECT DISTINCT REGEXP_REPLACE(NORMALIZE(UPPER(TRIM(t)), NFD), r'\p{Mn}', '') AS alias
  FROM textos WHERE NULLIF(TRIM(t), '') IS NOT NULL
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT provincia_codigo) FROM g) AS repetidas,
  (SELECT ABS(COUNT(*) - 24) FROM g) AS provincias_de_mas_o_de_menos,
  (SELECT COUNT(*) - COUNT(DISTINCT alias) FROM a) AS alias_repetidos,
  (SELECT COUNT(*) FROM a LEFT JOIN g USING (provincia_codigo) WHERE g.provincia IS NULL) AS alias_sin_provincia,
  (SELECT COUNT(*) FROM v LEFT JOIN a USING (alias) LEFT JOIN g USING (provincia_codigo)
    WHERE g.region IS DISTINCT FROM v.region) AS region_distinta,
  (SELECT COUNT(*) FROM usados LEFT JOIN a USING (alias)
    WHERE a.alias IS NULL AND usados.alias != '(SIN PROVINCIA)') AS textos_sin_alias
