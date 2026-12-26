-- Vuelta atrás de map_tienda_cliente. Es manual: el repo NO tiene sus filas.
-- Primero guarda una copia; borrar la copia después de comprobar que no hace falta.
CREATE TABLE `app-vendedores-shimano.shimano_model._respaldo_map_tienda_cliente` COPY `app-vendedores-shimano.shimano_model.map_tienda_cliente`;
DROP TABLE `app-vendedores-shimano.shimano_model.map_tienda_cliente`;
