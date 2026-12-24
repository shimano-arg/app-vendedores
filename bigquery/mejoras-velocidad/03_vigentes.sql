-- Mejora de velocidad 1, paso A: tabla con la versión actual de cada ficha de
-- cliente, para que v_ventas_lineas no recorra todo el historial de cambios
-- (client_applications_raw_raw_latest lee ~855 MiB en cada consulta).
--
-- ANTES DE CORRER
--   1. Que esté desplegada refrescarVigentesBqCF (la que rearma la tabla).
--      Si se cambia la vista sin ella, las fichas quedan congeladas.
--   2. Correr cada bloque por separado y mirar el resultado antes de seguir.
-- VUELTA ATRÁS: 03_vigentes_vuelta_atras.sql (vuelve la vista a como estaba).

-- ---------------------------------------------------------------------------
-- 1. Crear la tabla (misma sentencia que usa refrescarVigentesBqCF).
CREATE OR REPLACE TABLE `app-vendedores-shimano.shimano_app.client_applications_vigente`
CLUSTER BY document_id
AS SELECT * FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`;

-- ---------------------------------------------------------------------------
-- 2. Control: la tabla es idéntica a la vista, fila por fila, en los dos
--    sentidos. Las dos columnas tienen que dar 0 (si alguien cambió una ficha
--    entre el paso 1 y este, puede dar 1 o 2: volver a correr el paso 1).
SELECT
  (SELECT COUNT(*) FROM (
     SELECT TO_JSON_STRING(t) FROM `app-vendedores-shimano.shimano_app.client_applications_vigente` t
     EXCEPT DISTINCT
     SELECT TO_JSON_STRING(t) FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest` t
  )) AS solo_en_tabla,
  (SELECT COUNT(*) FROM (
     SELECT TO_JSON_STRING(t) FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest` t
     EXCEPT DISTINCT
     SELECT TO_JSON_STRING(t) FROM `app-vendedores-shimano.shimano_app.client_applications_vigente` t
  )) AS solo_en_vista;

-- ---------------------------------------------------------------------------
-- 3. Cambiar la vista: desde bigquery/etapa0
--      bash aplicar.sh nueva v_ventas_lineas
--    (hace un dry-run y después la aplica).

-- ---------------------------------------------------------------------------
-- 4. Control antes y después: correr este bloque ANTES del paso 3, guardar el
--    resultado, correrlo DESPUÉS y comparar. Tiene que dar exactamente lo
--    mismo: la huella cubre todas las columnas de todas las filas.
SELECT
  COUNT(*) AS filas,
  BIT_XOR(FARM_FINGERPRINT(TO_JSON_STRING(t))) AS huella,
  ROUND(SUM(importe_linea_ars), 2) AS importe
FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas` t;
