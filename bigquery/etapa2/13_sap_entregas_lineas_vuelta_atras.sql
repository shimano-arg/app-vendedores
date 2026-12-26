-- Vuelta atrás de 13_sap_entregas_lineas.sql. En esta etapa nadie lee la tabla.
-- ANTES: sacar entregas de DOCUMENTOS (functions/core/staging-sap-core.js) y desplegar stagingAppBqCF,
-- y borrar el campo `sap_deliveries_raw` de app_config/staging_sap_bq. staging_sap_disabled frena todas las de SAP.
-- No borra datos propios: la tabla se rearma desde sap_deliveries_raw.
DROP TABLE IF EXISTS `app-vendedores-shimano.shimano_stg.sap_entregas_lineas`;
