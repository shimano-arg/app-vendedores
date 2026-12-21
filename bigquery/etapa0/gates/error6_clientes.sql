-- Error 6: provincia de cada cliente en las tres vistas (para comparar antes y despues).
SELECT 'v_ventas_lineas' AS vista, card_code, STRING_AGG(DISTINCT IFNULL(provincia_cliente, '(null)'), ' | ' ORDER BY IFNULL(provincia_cliente, '(null)')) AS valor
FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas` GROUP BY 2
UNION ALL
SELECT 'v_backorder_reconstruido_mensual', card_code, STRING_AGG(DISTINCT IFNULL(provincia_cliente, '(null)'), ' | ' ORDER BY IFNULL(provincia_cliente, '(null)'))
FROM `app-vendedores-shimano.shimano_app.v_backorder_reconstruido_mensual` GROUP BY 2
UNION ALL
SELECT 'v_backorder_dashboard', card_code, STRING_AGG(DISTINCT IFNULL(provincia_cliente, '(null)'), ' | ' ORDER BY IFNULL(provincia_cliente, '(null)'))
FROM `app-vendedores-shimano.shimano_app.v_backorder_dashboard` GROUP BY 2
ORDER BY 1, 2
