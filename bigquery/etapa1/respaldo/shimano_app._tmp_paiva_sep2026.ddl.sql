-- Respaldo etapa 1: DDL de producción al 23/12/2026 (INFORMATION_SCHEMA.TABLES.ddl).
-- Solo documenta la estructura: la tabla se renombra, no se borra, y vuelve con baja.py volver.
CREATE TABLE `app-vendedores-shimano.shimano_app._tmp_paiva_sep2026`
(
  fecha_contab DATETIME,
  cod_cliente STRING,
  nro_factura INT64,
  tipo_doc STRING,
  cantidad FLOAT64,
  cod_articulo STRING,
  precio_unit_antes_dcto FLOAT64,
  dcto_linea_pct FLOAT64,
  dcto_linea_pesos FLOAT64,
  dcto_cbte_pct FLOAT64,
  dcto_cbte_prorrateado FLOAT64,
  venta_unit_neta FLOAT64,
  venta_total_neta FLOAT64,
  costo_unitario FLOAT64,
  costo_total FLOAT64,
  ssc STRING
);
