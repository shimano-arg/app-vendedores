-- Vuelta atrás de map_producto_regla. Es manual: el repo NO tiene sus filas.
-- Primero guarda una copia; borrar la copia después de comprobar que no hace falta.
CREATE TABLE `app-vendedores-shimano.shimano_model._respaldo_map_producto_regla` COPY `app-vendedores-shimano.shimano_model.map_producto_regla`;
DROP TABLE `app-vendedores-shimano.shimano_model.map_producto_regla`;
