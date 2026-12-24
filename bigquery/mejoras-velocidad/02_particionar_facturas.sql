-- Mejora de velocidad 2: particionar las tablas de facturas y notas de crédito
-- para que el borrado de la carga incremental lea solo las particiones y
-- bloques de los documentos del lote (hoy factura ~409 MiB por borrado).
--
-- ANTES DE CORRER
--   1. Que esté desplegado syncInvoicesBqIncrementalCF con el borrado por rango
--      y mergeado el cambio de scripts/sync_sap_to_bigquery.py (load_to_bq
--      copia la partición de la tabla). Si la carga completa corre con el
--      código viejo sobre la tabla particionada, BigQuery la rechaza.
--   2. Apagar la carga incremental: app_config/feature_flags
--      invoices_bq_incremental_disabled = true (boolean).
--   3. Correr fuera del horario de la carga completa (07:30, 10:30, 13:30,
--      16:30 y 22:30). Entre el DROP y el CREATE las vistas que leen estas
--      tablas fallan unos segundos.
--   4. Correr cada bloque por separado y mirar el resultado antes de seguir.
-- DESPUÉS: volver a poner invoices_bq_incremental_disabled = false.

-- ---------------------------------------------------------------------------
-- 0. Controles previos (deben dar 0 nulos)
SELECT 'sap_invoices_raw' AS tabla, COUNT(*) AS filas, COUNTIF(doc_date IS NULL) AS nulos
FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw`
UNION ALL
SELECT 'sap_credit_notes_raw', COUNT(*), COUNTIF(doc_date IS NULL)
FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw`;

-- Vistas de cualquier dataset que leen estas tablas (las vistas buscan la
-- tabla por nombre, así que siguen andando; esto es para saber cuáles mirar).
SELECT table_schema, table_name
FROM `region-southamerica-east1`.INFORMATION_SCHEMA.VIEWS
WHERE REGEXP_CONTAINS(view_definition, r'sap_invoices_raw|sap_credit_notes_raw')
ORDER BY 1, 2;

-- ---------------------------------------------------------------------------
-- 1. Copia instantánea de cada tabla (vence sola a los 7 días)
CREATE SNAPSHOT TABLE `app-vendedores-shimano.shimano_app.sap_invoices_raw_antes_particion`
CLONE `app-vendedores-shimano.shimano_app.sap_invoices_raw`
OPTIONS (expiration_timestamp = TIMESTAMP_ADD(CURRENT_TIMESTAMP(), INTERVAL 7 DAY));

CREATE SNAPSHOT TABLE `app-vendedores-shimano.shimano_app.sap_credit_notes_raw_antes_particion`
CLONE `app-vendedores-shimano.shimano_app.sap_credit_notes_raw`
OPTIONS (expiration_timestamp = TIMESTAMP_ADD(CURRENT_TIMESTAMP(), INTERVAL 7 DAY));

-- ---------------------------------------------------------------------------
-- 2. Recrear particionada por mes de doc_date y agrupada por doc_entry.
-- (BigQuery no deja cambiar la partición con CREATE OR REPLACE: hay que
-- borrar y crear. Se crea desde la copia del paso 1.)
DROP TABLE `app-vendedores-shimano.shimano_app.sap_invoices_raw`;
CREATE TABLE `app-vendedores-shimano.shimano_app.sap_invoices_raw`
PARTITION BY DATE_TRUNC(doc_date, MONTH)
CLUSTER BY doc_entry
AS SELECT * FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw_antes_particion`;

DROP TABLE `app-vendedores-shimano.shimano_app.sap_credit_notes_raw`;
CREATE TABLE `app-vendedores-shimano.shimano_app.sap_credit_notes_raw`
PARTITION BY DATE_TRUNC(doc_date, MONTH)
CLUSTER BY doc_entry
AS SELECT * FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw_antes_particion`;

-- ---------------------------------------------------------------------------
-- 3. Verificación: mismas filas y mismo contenido (las dos columnas de cada
-- fila tienen que coincidir).
SELECT 'facturas' AS tabla,
  (SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw_antes_particion`) AS filas_antes,
  (SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw`) AS filas_despues,
  (SELECT BIT_XOR(FARM_FINGERPRINT(TO_JSON_STRING(t))) FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw_antes_particion` t) AS huella_antes,
  (SELECT BIT_XOR(FARM_FINGERPRINT(TO_JSON_STRING(t))) FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw` t) AS huella_despues
UNION ALL
SELECT 'notas de crédito',
  (SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw_antes_particion`),
  (SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw`),
  (SELECT BIT_XOR(FARM_FINGERPRINT(TO_JSON_STRING(t))) FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw_antes_particion` t),
  (SELECT BIT_XOR(FARM_FINGERPRINT(TO_JSON_STRING(t))) FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw` t);

-- Que las vistas sigan andando (cada una debe devolver una fila sin error):
SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas`;
SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_app.v_facturas_sap_base`;
SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_app.v_deuda_facturas_detalle`;

-- ---------------------------------------------------------------------------
-- VUELTA ATRÁS (solo si algo salió mal; dentro de los 7 días de la copia).
-- Apagar antes la carga incremental como en "ANTES DE CORRER".
--
-- DROP TABLE `app-vendedores-shimano.shimano_app.sap_invoices_raw`;
-- CREATE TABLE `app-vendedores-shimano.shimano_app.sap_invoices_raw`
--   CLONE `app-vendedores-shimano.shimano_app.sap_invoices_raw_antes_particion`;
-- DROP TABLE `app-vendedores-shimano.shimano_app.sap_credit_notes_raw`;
-- CREATE TABLE `app-vendedores-shimano.shimano_app.sap_credit_notes_raw`
--   CLONE `app-vendedores-shimano.shimano_app.sap_credit_notes_raw_antes_particion`;
--
-- Ojo: lo que la carga incremental escribió después de particionar se pierde
-- con la vuelta atrás; la próxima carga completa lo repone.

-- ---------------------------------------------------------------------------
-- MEDICIÓN (antes y una semana después): bytes por borrado.
SELECT destination_table.table_id AS tabla, COUNT(*) AS borrados,
  ROUND(AVG(total_bytes_billed)/POW(1024,2)) AS mib_por_borrado,
  ROUND(SUM(total_bytes_billed)/POW(1024,3),1) AS gib_semana
FROM `region-southamerica-east1`.INFORMATION_SCHEMA.JOBS_BY_PROJECT
WHERE creation_time > TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 7 DAY)
  AND job_type = 'QUERY' AND statement_type = 'DELETE'
  AND destination_table.table_id IN ('sap_invoices_raw', 'sap_credit_notes_raw')
GROUP BY 1;
