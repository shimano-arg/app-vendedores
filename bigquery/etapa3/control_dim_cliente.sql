-- Control de dim_cliente contra las vistas de hoy, cliente por cliente. Todo tiene que dar 0,
-- menos informar_*.
WITH c AS (SELECT * FROM `app-vendedores-shimano.shimano_model.dim_cliente`),
hoy AS (SELECT UPPER(TRIM(card_code)) AS card_code, cliente, division, provincia, vendedor_key, en_maestro
  FROM `app-vendedores-shimano.shimano_app.v_dim_cliente`),
zona AS (SELECT UPPER(TRIM(card_code)) AS card_code, zona, subzona FROM `app-vendedores-shimano.shimano_app.v_dim_zona_cliente`),
j AS (
  SELECT c.*, h.card_code IS NOT NULL AS en_vista, h.cliente, h.division AS division_hoy, h.vendedor_key AS vendedor_hoy,
    z.zona AS zona_hoy, z.subzona AS subzona_hoy,
    CASE REGEXP_REPLACE(NORMALIZE(UPPER(TRIM(h.provincia)), NFD), r'\p{Mn}', '')
      WHEN 'CAPITAL FEDERAL' THEN 'CABA' WHEN 'CIUDAD AUTONOMA DE BUENOS AIRES' THEN 'CABA'
      WHEN '' THEN NULL
      ELSE REGEXP_REPLACE(NORMALIZE(UPPER(TRIM(h.provincia)), NFD), r'\p{Mn}', '') END AS provincia_hoy
  FROM c LEFT JOIN hoy h USING (card_code) LEFT JOIN zona z USING (card_code)
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT card_code) FROM c) AS repetidos,
  COUNTIF(NOT en_vista) AS solo_en_modelo,
  (SELECT COUNT(*) FROM hoy LEFT JOIN c USING (card_code) WHERE hoy.en_maestro AND c.card_code IS NULL) AS solo_en_vista,
  COUNTIF(nombre IS DISTINCT FROM cliente OR division IS DISTINCT FROM division_hoy) AS nombre_o_division_distinta,
  COUNTIF(provincia IS DISTINCT FROM provincia_hoy) AS provincia_distinta,
  -- Vendedor distinto sin una regla que lo explique: ni Bike (10), ni empleado (11), ni grupo (6).
  COUNTIF(vendedor_key != vendedor_hoy AND vendedor_origen NOT IN
    ('sap', 'cuenta_empleado', 'empresa_del_grupo', 'decision_manual')
    AND vendedor_key != 'EMPLEADO') AS vendedor_sin_explicar,
  -- Decidido el 25/12/2026: las zonas quedan como están hoy.
  COUNTIF(zona IS DISTINCT FROM zona_hoy OR subzona IS DISTINCT FROM subzona_hoy) AS zona_distinta,
  -- El de la cartera es el de Pesca si el cliente compra Pesca (decidido el 25/12/2026).
  COUNTIF(vendedor_key IS DISTINCT FROM IF(division IN ('2', '3'), vendedor_pesca_key, vendedor_bike_key)) AS vendedor_de_cartera_mal,
  COUNTIF(vendedor_pesca_key != vendedor_bike_key) AS informar_con_dos_vendedores,
  (SELECT ABS(COUNTIF(es_intercompany) - (SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_app.dim_intercompany`)) FROM c) AS grupo_de_mas_o_de_menos,
  -- Clientes que solo están en documentos: v_dim_cliente los agrega como SIN MAESTRO.
  (SELECT COUNTIF(NOT en_maestro) FROM hoy) AS informar_sin_maestro
FROM j
