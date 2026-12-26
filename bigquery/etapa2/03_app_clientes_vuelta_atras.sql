-- Vuelta atrás de 03_app_clientes.sql. En esta etapa nadie lee la tabla.
-- ANTES: sacar clientes de COLECCIONES (functions/core/staging-app-core.js) y desplegar stagingAppBqCF,
-- y borrar el campo `clientes` de app_config/staging_app_bq. staging_app_disabled frena todas las colecciones.
-- No borra datos propios: la tabla se rearma desde client_master_raw_raw_changelog.
DROP TABLE IF EXISTS `app-vendedores-shimano.shimano_stg.app_clientes`;
