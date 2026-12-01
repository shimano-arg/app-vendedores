-- ============================================================
-- 033_planner_positions.sql
-- R19 Frente B — Planner Kanban drag-drop persistido.
--
-- Contexto:
--   En R18 Frente C el Planner Kanban (apps/api/src/routes/planner.ts)
--   es read-only: derivada de v_planner_pedidos. En R18 Frente B PARTIAL
--   el drag-drop frontend movia cards entre columnas pero NO persistia:
--   un refresh perdia el orden manual del vendedor.
--
-- Esta tabla guarda posiciones manuales por (usuario, pedido). Es overlay:
--   - `column_override` opcional: si NULL se usa la columna derivada
--     (v_planner_pedidos.planner_column).
--   - `position_index` ordena dentro de la columna (menor = arriba).
--   - `user_uid` scope por usuario — el drag de Pablo no mueve la de Maria.
--
-- Invariantes:
--   - UNIQUE (user_uid, pedido_id): un override por usuario+pedido.
--   - Si el pedido se borra (no deberia ocurrir), la fila overlay queda
--     huerfana hasta que un listPositions sin FK la ignore (defensivo).
--     No agregamos FK CASCADE porque `pedidos` ya tiene ON DELETE RESTRICT
--     en relaciones existentes; preferimos sweep manual via quarantine.
--
-- Observaciones:
--   - NO toca pedidos.state ni nada transaccional (I7 preservado).
--   - position_index como FLOAT permite inserts intermedios sin rebalance.
-- ============================================================

CREATE TABLE IF NOT EXISTS planner_positions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_uid          TEXT NOT NULL CHECK (char_length(user_uid) BETWEEN 1 AND 128),
  pedido_id         TEXT NOT NULL CHECK (char_length(pedido_id) BETWEEN 1 AND 64),
  column_override   TEXT CHECK (column_override IN ('oferta','pending','confirmado','asig','facturar','entregado')),
  position_index    DOUBLE PRECISION NOT NULL DEFAULT 0,
  updated_by_uid    TEXT NOT NULL CHECK (char_length(updated_by_uid) BETWEEN 1 AND 128),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_planner_positions_user_pedido
  ON planner_positions(user_uid, pedido_id);

CREATE INDEX IF NOT EXISTS idx_planner_positions_user_column
  ON planner_positions(user_uid, column_override, position_index)
  WHERE column_override IS NOT NULL;

DROP TRIGGER IF EXISTS trg_planner_positions_updated_at ON planner_positions;
CREATE TRIGGER trg_planner_positions_updated_at BEFORE UPDATE ON planner_positions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE planner_positions IS
  'R19 Frente B — Posiciones manuales (drag-drop) del Planner Kanban por usuario+pedido. Overlay sobre v_planner_pedidos.';
COMMENT ON COLUMN planner_positions.column_override IS
  'Columna donde el vendedor dejó la card. NULL = usar la columna derivada por v_planner_pedidos.';
COMMENT ON COLUMN planner_positions.position_index IS
  'Orden intra-columna. DOUBLE PRECISION para inserts intermedios sin rebalance.';
