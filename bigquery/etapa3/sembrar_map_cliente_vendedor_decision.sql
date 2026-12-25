-- Siembra de map_cliente_vendedor_decision. NO correr sin el OK. Se corre UNA sola vez: después se edita a mano en BigQuery.
-- Con IF NOT EXISTS, volver a correrla no pisa los cambios hechos a mano.
-- Arranca vacía. Es para los clientes que ninguna regla resuelve (por ejemplo, los de división 3).
CREATE TABLE IF NOT EXISTS `app-vendedores-shimano.shimano_model.map_cliente_vendedor_decision` (
  card_code STRING NOT NULL, vendedor_key STRING NOT NULL, motivo STRING, fecha DATE
) OPTIONS (description = 'Asignación manual: vendedor decidido a mano para un cliente que las reglas no resuelven. Gana sobre map_cliente_vendedor. Clave: card_code.')
AS
SELECT CAST(NULL AS STRING) AS card_code, CAST(NULL AS STRING) AS vendedor_key,
  CAST(NULL AS STRING) AS motivo, CAST(NULL AS DATE) AS fecha
FROM UNNEST([1]) WHERE FALSE;
