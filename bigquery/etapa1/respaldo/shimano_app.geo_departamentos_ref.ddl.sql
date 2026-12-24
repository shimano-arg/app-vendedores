-- Respaldo etapa 1: DDL de producción al 23/12/2026 (INFORMATION_SCHEMA.TABLES.ddl).
-- Solo documenta la estructura: la tabla se renombra, no se borra, y vuelve con baja.py volver.
CREATE TABLE `app-vendedores-shimano.shimano_app.geo_departamentos_ref`
(
  provincia STRING,
  departamento STRING,
  cabecera STRING,
  prov_depto STRING,
  topo_id INT64,
  provincia_norm STRING,
  departamento_norm STRING
);
