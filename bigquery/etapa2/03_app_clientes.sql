-- Etapa 2, clientes: primera carga (el dataset shimano_stg ya existe). NO correr sin el OK.
-- El SQL de la tabla es el mismo que usa stagingAppBqCF (lo controla un test).
-- Vuelta atrás: 03_app_clientes_vuelta_atras.sql.
CREATE OR REPLACE TABLE `app-vendedores-shimano.shimano_stg.app_clientes`
CLUSTER BY document_id
OPTIONS (description = 'Staging: última versión de cada documento de clientes (una fila por documento). borrado = TRUE si el documento ya no existe en la app. Sin reglas de negocio. La escribe stagingAppBqCF.')
AS SELECT
  document_name, document_id, timestamp, event_id, operation, data, old_data,
  operation = 'DELETE' AS borrado,
  CURRENT_TIMESTAMP() AS _loaded_at
FROM `app-vendedores-shimano.shimano_app.client_master_raw_raw_changelog`
WHERE TRUE
QUALIFY ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY timestamp DESC, event_id DESC) = 1;
