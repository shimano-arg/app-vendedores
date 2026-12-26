-- Control de map_cliente_vendedor_decision. Todo tiene que dar 0.
WITH d AS (SELECT * FROM `app-vendedores-shimano.shimano_model.map_cliente_vendedor_decision`)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT UPPER(TRIM(card_code))) FROM d) AS repetidos,
  (SELECT COUNT(*) FROM d LEFT JOIN `app-vendedores-shimano.shimano_model.dim_vendedor` v USING (vendedor_key)
    WHERE v.vendedor_key IS NULL) AS vendedor_inexistente
