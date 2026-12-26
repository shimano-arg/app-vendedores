-- Vuelta atrás de 12_sap_ordenes_lineas.sql. En esta etapa nadie lee la tabla.
-- ANTES: sacar órdenes de venta de DOCUMENTOS (functions/core/staging-sap-core.js) y desplegar stagingAppBqCF,
-- y borrar el campo `sap_orders_raw` de app_config/staging_sap_bq. staging_sap_disabled frena todas las de SAP.
-- No borra datos propios: la tabla se rearma desde sap_orders_raw.
DROP TABLE IF EXISTS `app-vendedores-shimano.shimano_stg.sap_ordenes_lineas`;
