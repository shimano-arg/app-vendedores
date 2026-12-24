-- Error 6: la definicion aplicada en produccion ya no tiene NOT IN con NULL
-- y tiene el filtro nuevo en las dos ramas.
SELECT table_name,
  STRPOS(view_definition, "'', NULL)") > 0 AS tiene_not_in_null,
  ARRAY_LENGTH(REGEXP_EXTRACT_ALL(view_definition,
    r"IS NOT NULL\s+AND JSON_VALUE\(data, '\$\.provincia'\) NOT IN \('\(sin provincia\)', ''\)")) AS ramas_con_filtro_nuevo
FROM `app-vendedores-shimano.shimano_app.INFORMATION_SCHEMA.VIEWS`
WHERE table_name IN ('v_ventas_lineas', 'v_backorder_dashboard', 'v_backorder_reconstruido_mensual')
ORDER BY 1
