-- Siembra de map_tienda_cliente. NO correr sin el OK. Se corre UNA sola vez: después se edita a mano en BigQuery.
-- Con IF NOT EXISTS, volver a correrla no pisa los cambios hechos a mano.
CREATE TABLE IF NOT EXISTS `app-vendedores-shimano.shimano_model.map_tienda_cliente` (
  tienda_normalizada STRING NOT NULL, card_code STRING NOT NULL, nota STRING, creada_en TIMESTAMP, creada_por STRING
) OPTIONS (description = 'Asignación manual: cliente que corresponde al nombre de tienda escrito en una visita, cuando el cruce por nombre se equivoca. El nombre se normaliza como en v_visitas_clientes_match. Clave: tienda_normalizada.')
AS
SELECT tienda_normalizada, UPPER(TRIM(card_code)) AS card_code, nota, created_at AS creada_en, created_by AS creada_por
FROM `app-vendedores-shimano.shimano_app.map_tienda_cliente_manual`;
