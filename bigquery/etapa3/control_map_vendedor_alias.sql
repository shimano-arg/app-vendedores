-- Control de map_vendedor_alias. Todo tiene que dar 0, menos informar_*.
WITH a AS (SELECT * FROM `app-vendedores-shimano.shimano_model.map_vendedor_alias`),
usados AS (
  SELECT UPPER(TRIM(JSON_VALUE(data, '$.assignedVendor'))) AS alias FROM `app-vendedores-shimano.shimano_stg.app_altas`
  UNION DISTINCT
  SELECT UPPER(TRIM(JSON_VALUE(data, '$.vendor'))) FROM `app-vendedores-shimano.shimano_stg.app_clientes` WHERE NOT borrado
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT alias) FROM a) AS repetidos,
  (SELECT COUNTIF(alias != UPPER(TRIM(alias))) FROM a) AS sin_normalizar,
  (SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_app.vendedor_aliases` v LEFT JOIN a ON a.alias = UPPER(TRIM(v.alias))
    WHERE a.vendedor_key IS NULL OR (a.vendedor_key != v.vendedor_key AND a.vendedor_key != 'EMPLEADO')) AS distintos_a_hoy,
  -- Nombres en uso que nadie tradujo (los usuarios ADMIN no son vendedores).
  (SELECT COUNT(*) FROM usados LEFT JOIN a USING (alias)
    WHERE usados.alias != '' AND a.alias IS NULL AND NOT STARTS_WITH(usados.alias, 'ADMIN_')) AS informar_textos_sin_alias
