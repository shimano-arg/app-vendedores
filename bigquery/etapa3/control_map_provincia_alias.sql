-- Control de map_provincia_alias. Todo tiene que dar 0. El uso de cada texto lo mira control_dim_geografia.sql.
WITH a AS (SELECT * FROM `app-vendedores-shimano.shimano_model.map_provincia_alias`)
SELECT
  COUNT(*) - COUNT(DISTINCT alias) AS repetidos,
  COUNTIF(alias != REGEXP_REPLACE(NORMALIZE(UPPER(TRIM(alias)), NFD), r'\p{Mn}', '')) AS sin_normalizar,
  ABS(COUNT(DISTINCT provincia_codigo) - 24) AS provincias_sin_alias
FROM a
