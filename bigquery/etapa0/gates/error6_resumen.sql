-- Error 6: invariantes de las tres vistas que usan la provincia de respaldo del maestro.
SELECT 'v_ventas_lineas' AS vista, FORMAT_DATE('%Y-%m', doc_date) AS mes, COUNT(*) AS filas,
  ROUND(SUM(importe_linea_ars)) AS importe_ars, COUNT(DISTINCT IF(provincia_cliente IS NOT NULL, card_code, NULL)) AS clientes_con_provincia
FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas` WHERE doc_date BETWEEN '2026-01-01' AND '2026-11-30' GROUP BY 2
UNION ALL
SELECT 'v_backorder_reconstruido_mensual', FORMAT_DATE('%Y-%m', mes_fin), COUNT(*), ROUND(SUM(pendiente_ars)),
  COUNT(DISTINCT IF(provincia_cliente IS NOT NULL, card_code, NULL))
FROM `app-vendedores-shimano.shimano_app.v_backorder_reconstruido_mensual` WHERE mes_fin < '2026-12-01' GROUP BY 2
UNION ALL
SELECT 'v_backorder_dashboard', 'actual', COUNT(*), ROUND(SUM(pendiente_ars)),
  COUNT(DISTINCT IF(provincia_cliente IS NOT NULL, card_code, NULL))
FROM `app-vendedores-shimano.shimano_app.v_backorder_dashboard`
UNION ALL
-- La rama de respaldo: cuantas filas pasan el filtro viejo y cuantas el nuevo.
SELECT 'rama_respaldo_maestro', 'filtro_viejo', COUNTIF(JSON_VALUE(data, '$.provincia') NOT IN ('(sin provincia)', '', NULL)), NULL, NULL
FROM `app-vendedores-shimano.shimano_app.client_master_raw_raw_latest` WHERE JSON_VALUE(data, '$.sapCardCode') IS NOT NULL
UNION ALL
SELECT 'rama_respaldo_maestro', 'filtro_nuevo', COUNTIF(JSON_VALUE(data, '$.provincia') IS NOT NULL AND JSON_VALUE(data, '$.provincia') NOT IN ('(sin provincia)', '')), NULL, NULL
FROM `app-vendedores-shimano.shimano_app.client_master_raw_raw_latest` WHERE JSON_VALUE(data, '$.sapCardCode') IS NOT NULL
ORDER BY 1, 2
