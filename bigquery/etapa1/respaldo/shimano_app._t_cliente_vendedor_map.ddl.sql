-- Respaldo etapa 1: DDL de producción al 23/12/2026 (INFORMATION_SCHEMA.TABLES.ddl).
-- Solo documenta la estructura: la tabla se renombra, no se borra, y vuelve con baja.py volver.
CREATE TABLE `app-vendedores-shimano.shimano_app._t_cliente_vendedor_map`
(
  card_code STRING,
  vendedor_key STRING
)
OPTIONS(
  description="Snapshot card_code -> vendedor_key. Refrescar via scheduled query diario antes del refresh PBI."
);
