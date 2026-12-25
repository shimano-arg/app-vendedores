-- Vuelta atrás de 04_app_rendiciones.sql. En esta etapa nadie lee la tabla.
-- ANTES: sacar rendiciones de COLECCIONES (functions/core/staging-app-core.js) y desplegar stagingAppBqCF,
-- y borrar el campo `rendiciones` de app_config/staging_app_bq. staging_app_disabled frena todas las colecciones.
-- No borra datos propios: la tabla se rearma desde rendiciones_raw_raw_changelog.
DROP TABLE IF EXISTS `app-vendedores-shimano.shimano_stg.app_rendiciones`;
