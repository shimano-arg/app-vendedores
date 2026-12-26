-- Vuelta atrás de 10_sap_facturas_lineas.sql. En esta etapa nadie lee la tabla.
-- ANTES: sacar facturas de DOCUMENTOS (functions/core/staging-sap-core.js) y desplegar stagingAppBqCF,
-- y borrar el campo `sap_invoices_raw` de app_config/staging_sap_bq. staging_sap_disabled frena todas las de SAP.
-- No borra datos propios: la tabla se rearma desde sap_invoices_raw.
DROP TABLE IF EXISTS `app-vendedores-shimano.shimano_stg.sap_facturas_lineas`;
