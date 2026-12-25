-- Vuelta atrás de map_vendedor_alias. Es manual: el repo NO tiene sus filas.
-- Primero guarda una copia; borrar la copia después de comprobar que no hace falta.
CREATE TABLE `app-vendedores-shimano.shimano_model._respaldo_map_vendedor_alias` COPY `app-vendedores-shimano.shimano_model.map_vendedor_alias`;
DROP TABLE `app-vendedores-shimano.shimano_model.map_vendedor_alias`;
