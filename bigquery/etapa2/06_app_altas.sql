-- Etapa 2, solicitudes de alta: vista de staging. NO correr sin el OK.
-- No arma otra tabla: reusa client_applications_vigente, que mantiene refrescarVigentesBqCF.
-- borrado es siempre FALSE: esa tabla solo trae las altas que existen hoy. Una alta borrada no
-- figura; su rastro queda en client_applications_raw_raw_changelog.
-- Vuelta atrás: 06_app_altas_vuelta_atras.sql.
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_stg.app_altas`
OPTIONS (description = 'Staging: última versión de cada solicitud de alta vigente (una fila por documento). Es una vista sobre shimano_app.client_applications_vigente, que mantiene refrescarVigentesBqCF cada 60 minutos si hubo cambios. borrado es siempre FALSE: las altas borradas no figuran. Sin reglas de negocio.')
AS SELECT
  document_name, document_id, timestamp, event_id, operation, data, old_data,
  FALSE AS borrado
FROM `app-vendedores-shimano.shimano_app.client_applications_vigente`;
