-- Error 2, gate (d): foto cliente por cliente de lo que depende de client_applications_view.
SELECT 'v_dim_zona_cliente' AS vista, card_code, CONCAT(zona, ' | ', zona_vendedor, ' | ', subzona) AS valor
FROM `app-vendedores-shimano.shimano_app.v_dim_zona_cliente`
UNION ALL
SELECT 'v_cliente_vendedor_app', card_code_sap, vendedor_key
FROM `app-vendedores-shimano.shimano_app.v_cliente_vendedor_app`
UNION ALL
SELECT 'v_dim_cliente', card_code, CONCAT(IFNULL(vendedor_key,''), ' | ', IFNULL(provincia,''), ' | ', IFNULL(region,''))
FROM `app-vendedores-shimano.shimano_app.v_dim_cliente`
ORDER BY 1, 2
