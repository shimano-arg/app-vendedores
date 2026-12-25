-- Etapa 2, rendiciones: primera carga (el dataset shimano_stg ya existe). NO correr sin el OK.
-- El SQL de la tabla es el mismo que usa stagingAppBqCF (lo controla un test).
-- Vuelta atrás: 04_app_rendiciones_vuelta_atras.sql.
CREATE OR REPLACE TABLE `app-vendedores-shimano.shimano_stg.app_rendiciones`
CLUSTER BY document_id
OPTIONS (description = 'Staging: última versión de cada documento de rendiciones (una fila por documento). borrado = TRUE si el documento ya no existe en la app. Sin reglas de negocio. La escribe stagingAppBqCF.')
AS SELECT
  document_name, document_id, timestamp, event_id, operation, data, old_data,
  operation = 'DELETE' AS borrado,
  CURRENT_TIMESTAMP() AS _loaded_at
FROM `app-vendedores-shimano.shimano_app.rendiciones_raw_raw_changelog`
WHERE TRUE
QUALIFY ROW_NUMBER() OVER (PARTITION BY document_name ORDER BY timestamp DESC, event_id DESC) = 1;
