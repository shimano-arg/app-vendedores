-- Control de map_cliente_vendedor. Todo tiene que dar 0, menos las columnas informar_*.
-- Las reglas se vuelven a comprobar contra las fuentes, no contra la lógica de la tabla.
WITH m AS (SELECT * FROM `app-vendedores-shimano.shimano_model.map_cliente_vendedor`),
al AS (SELECT * FROM `app-vendedores-shimano.shimano_model.map_vendedor_alias`),
bp AS (SELECT UPPER(TRIM(card_code)) AS card_code, u_division, sales_person_code
  FROM `app-vendedores-shimano.shimano_app.sap_bp_raw`),
-- Vendedor de la app según la vista que hoy usa la app para los clientes de Pesca.
hoy AS (SELECT UPPER(TRIM(card_code_sap)) AS card_code, vendedor_key
  FROM `app-vendedores-shimano.shimano_app.v_cliente_vendedor_app`)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT card_code) FROM m) AS repetidos,
  (SELECT COUNT(*) FROM bp FULL OUTER JOIN m USING (card_code)
    WHERE bp.u_division IS NULL OR m.origen IS NULL) AS clientes_distintos,
  (SELECT COUNT(*) - COUNT(DISTINCT alias) FROM al) AS alias_repetidos,
  (SELECT COUNT(*) FROM m LEFT JOIN `app-vendedores-shimano.shimano_model.dim_vendedor` v USING (vendedor_key)
    WHERE v.vendedor_key IS NULL) AS vendedor_inexistente,
  (SELECT COUNTIF((STARTS_WITH(card_code, 'EMPL')) != (vendedor_key = 'EMPLEADO') AND origen != 'app_alta') FROM m) AS empleados_mal,
  (SELECT COUNT(*) FROM bp JOIN m USING (card_code)
    WHERE bp.u_division = '1' AND m.origen = 'sap'
      AND (IFNULL(bp.sales_person_code, -1) IN (19, -1)) != (m.vendedor_key = 'SIN_ASIGNAR')) AS bike_generico_mal,
  (SELECT COUNTIF(vendedor_key = 'A_DEFINIR') FROM m) AS informar_a_definir,
  (SELECT COUNT(*) FROM bp JOIN m USING (card_code) JOIN hoy USING (card_code)
    WHERE bp.u_division = '2' AND STARTS_WITH(m.origen, 'app')
      AND hoy.vendedor_key != m.vendedor_key) AS informar_pesca_distinto_a_la_vista_de_la_app
