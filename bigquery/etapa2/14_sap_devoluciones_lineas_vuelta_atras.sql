-- Vuelta atrás de 14_sap_devoluciones_lineas.sql. En esta etapa nadie lee la tabla.
-- ANTES: sacar devoluciones de DOCUMENTOS (functions/core/staging-sap-core.js) y desplegar stagingAppBqCF,
-- y borrar el campo `sap_returns_raw` de app_config/staging_sap_bq. staging_sap_disabled frena todas las de SAP.
-- No borra datos propios: la tabla se rearma desde sap_returns_raw.
DROP TABLE IF EXISTS `app-vendedores-shimano.shimano_stg.sap_devoluciones_lineas`;
