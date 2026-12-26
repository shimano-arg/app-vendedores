-- Vuelta atrás de map_provincia_alias. Es manual: el repo NO tiene sus filas.
-- Primero guarda una copia; borrar la copia después de comprobar que no hace falta.
CREATE TABLE `app-vendedores-shimano.shimano_model._respaldo_map_provincia_alias` COPY `app-vendedores-shimano.shimano_model.map_provincia_alias`;
DROP TABLE `app-vendedores-shimano.shimano_model.map_provincia_alias`;
