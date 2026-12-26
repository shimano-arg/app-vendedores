-- Control de map_tienda_cliente. Todo tiene que dar 0. Hoy la tabla de origen está vacía.
WITH t AS (SELECT * FROM `app-vendedores-shimano.shimano_model.map_tienda_cliente`)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT tienda_normalizada) FROM t) AS repetidas,
  (SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_app.map_tienda_cliente_manual` m
    LEFT JOIN t USING (tienda_normalizada) WHERE t.card_code IS NULL) AS faltan
