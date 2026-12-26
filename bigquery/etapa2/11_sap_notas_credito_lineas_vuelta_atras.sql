-- Vuelta atrás de 11_sap_notas_credito_lineas.sql. En esta etapa nadie lee la tabla.
-- ANTES: sacar notas de crédito de DOCUMENTOS (functions/core/staging-sap-core.js) y desplegar stagingAppBqCF,
-- y borrar el campo `sap_credit_notes_raw` de app_config/staging_sap_bq. staging_sap_disabled frena todas las de SAP.
-- No borra datos propios: la tabla se rearma desde sap_credit_notes_raw.
DROP TABLE IF EXISTS `app-vendedores-shimano.shimano_stg.sap_notas_credito_lineas`;
