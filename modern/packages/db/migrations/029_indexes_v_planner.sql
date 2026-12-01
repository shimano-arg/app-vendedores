-- ============================================================
-- 029_indexes_v_planner.sql
-- R17 Frente A PR-029 — Índices focalizados para v_planner_pedidos
-- y queries del Planner Kanban.
--
-- CORRECCIONES R17 §4 aplicadas:
--   - Columna header correcta: `pedidos.state` (NO `pedidos.estado`).
--   - Columna línea real: `pedido_lineas.estado` (ya existe desde 010).
--     El nombre `idx_pedido_lineas_pedido_id_state` del plan R16 §12
--     usaba una convención que NO se corresponde con el schema; se
--     respeta el nombre de columna real → índice: pedido_id_estado.
--   - No duplicar índices existentes: 001_init tiene idx_pedidos_state
--     y idx_pedidos_vendedor; 010_pedido_lineas tiene idx_pedido_lineas_estado.
--     Los índices que agregamos aquí son COMPUESTOS filtrados a los
--     estados del Kanban (oferta/ordenes/facturar) para servir la vista.
--
-- Idempotente (CREATE INDEX IF NOT EXISTS).
-- ============================================================

-- ------------------------------------------------------------
-- idx_pedidos_state_vendedor (filtrado al conjunto Kanban activo).
--
-- v_planner_pedidos agrupa por pedido y expone una columna derivada.
-- Las queries tipicas filtran por vendedor + state visible en Kanban.
-- Los estados 'oferta'/'ordenes'/'facturar' NO son valores de la
-- columna pedidos.state (esa enum es draft/pending/confirmed/...);
-- SON clasificaciones derivadas por v_planner_pedidos. El índice aquí
-- cubre el filtro base de la vista: state IN ('pending','confirmed','backorder').
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_pedidos_state_vendedor
  ON pedidos(state, vendedor_id, created_at DESC)
  WHERE state IN ('pending','confirmed','backorder');

-- ------------------------------------------------------------
-- idx_pedido_lineas_pedido_id_estado — JOIN v_planner_pedidos.
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_pedido_lineas_pedido_id_estado
  ON pedido_lineas(pedido_id, estado);

-- ------------------------------------------------------------
-- Índice extra: cobrar queries "líneas facturadas" en Planner.
-- v_planner_pedidos deriva 'facturar' con BOOL_OR(estado='invoiced'
-- AND qty_invoiced > 0). Un índice parcial lo acelera.
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_pedido_lineas_invoiced_open
  ON pedido_lineas(pedido_id)
  WHERE estado = 'invoiced' AND qty_invoiced > 0;

-- ------------------------------------------------------------
-- Consulta de verificación (para humans: NO ejecuta en migration).
--
--   SELECT * FROM pg_indexes
--   WHERE schemaname = 'public'
--     AND tablename IN ('pedidos','pedido_lineas')
--   ORDER BY tablename, indexname;
--
-- EXPLAIN ANALYZE recomendado con fixtures representativos:
--   EXPLAIN (ANALYZE, BUFFERS)
--   SELECT * FROM v_planner_pedidos
--   WHERE vendedor_id = 'V001' AND state IN ('pending','confirmed');
-- ============================================================

COMMENT ON INDEX idx_pedidos_state_vendedor IS
  'R17 §4 PR-029 — Filtra state IN (pending,confirmed,backorder) × vendedor_id para Planner Kanban.';
COMMENT ON INDEX idx_pedido_lineas_pedido_id_estado IS
  'R17 §4 PR-029 — JOIN v_planner_pedidos. Columna real en PG es "estado" (no "state").';
