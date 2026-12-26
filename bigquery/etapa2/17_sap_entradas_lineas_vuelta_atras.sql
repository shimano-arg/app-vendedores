-- Vuelta atrás de 17_sap_entradas_lineas.sql. En esta etapa nadie lee la tabla.
-- ANTES: sacar entradas de stock de DOCUMENTOS (functions/core/staging-sap-core.js) y desplegar stagingAppBqCF,
-- y borrar el campo `sap_inventory_gen_entries_raw` de app_config/staging_sap_bq. staging_sap_disabled frena todas las de SAP.
-- No borra datos propios: la tabla se rearma desde sap_inventory_gen_entries_raw.
DROP TABLE IF EXISTS `app-vendedores-shimano.shimano_stg.sap_entradas_lineas`;
