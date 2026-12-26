-- Vuelta atrás de 02_app_visitas.sql. En esta etapa nadie lee la tabla.
-- ANTES: sacar visitas de COLECCIONES (functions/core/staging-app-core.js) y desplegar stagingAppBqCF,
-- y borrar el campo `visitas` de app_config/staging_app_bq. staging_app_disabled también frena pedidos.
-- No borra datos propios: la tabla se rearma desde visits_raw_raw_changelog.
DROP TABLE IF EXISTS `app-vendedores-shimano.shimano_stg.app_visitas`;
