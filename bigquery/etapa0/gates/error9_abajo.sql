-- Error 9: filas e importes de las vistas que dependen de dim_intercompany, por cliente del grupo y resto.
WITH grupo AS (SELECT card_code FROM `app-vendedores-shimano.shimano_app.sap_bp_raw` WHERE STARTS_WITH(card_code, 'CS') AND UPPER(card_name) LIKE 'SHIMANO%')
SELECT 'v_facturas_sap' AS vista, card_code IN (SELECT card_code FROM grupo) AS del_grupo, COUNT(*) AS filas, ROUND(SUM(doc_total)) AS importe
FROM `app-vendedores-shimano.shimano_app.v_facturas_sap` GROUP BY 2
UNION ALL
SELECT 'v_cobros_factura', card_code IN (SELECT card_code FROM grupo), COUNT(*), NULL
FROM `app-vendedores-shimano.shimano_app.v_cobros_factura` GROUP BY 2
UNION ALL
SELECT 'v_dim_cliente', card_code IN (SELECT card_code FROM grupo), COUNT(*), NULL
FROM `app-vendedores-shimano.shimano_app.v_dim_cliente` GROUP BY 2
ORDER BY 1, 2
