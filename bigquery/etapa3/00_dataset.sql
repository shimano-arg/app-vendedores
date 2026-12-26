-- Etapa 3: dataset del modelo. NO correr sin el OK. Va antes de sembrar tablas y de desplegar modeloBqCF.
CREATE SCHEMA IF NOT EXISTS `app-vendedores-shimano.shimano_model`
OPTIONS (location = 'southamerica-east1', description = 'Modelo: dimensiones (dim_), asignaciones (map_) y hechos (fct_). Cada regla de negocio se resuelve acá una sola vez.');
