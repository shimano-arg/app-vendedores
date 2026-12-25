-- Vuelta atrás de map_cliente_vendedor_decision. Es manual: el repo NO tiene sus filas.
-- Primero guarda una copia; borrar la copia después de comprobar que no hace falta.
CREATE TABLE `app-vendedores-shimano.shimano_model._respaldo_map_cliente_vendedor_decision` COPY `app-vendedores-shimano.shimano_model.map_cliente_vendedor_decision`;
DROP TABLE `app-vendedores-shimano.shimano_model.map_cliente_vendedor_decision`;
