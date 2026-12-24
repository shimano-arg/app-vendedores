-- Vuelta atrás de 01_app_pedidos.sql. En esta etapa nadie lee la tabla.
-- ANTES: borrar la función stagingAppBqCF (o prender staging_app_disabled), si no la vuelve a crear.
-- No borra datos propios: la tabla se rearma desde pedidos_raw_raw_changelog.
DROP TABLE IF EXISTS `app-vendedores-shimano.shimano_stg.app_pedidos`;
-- Solo si el dataset quedó vacío (sin CASCADE: falla si tiene otra tabla).
-- DROP SCHEMA `app-vendedores-shimano.shimano_stg`;
