-- ============================================================
-- 012_backorder.sql
-- Ítems pendientes (Backorder) generados por split cuando getDisp < qty.
-- Ver invariante I2 + src/pure/pedido-split.js legacy.
-- ============================================================

CREATE TABLE IF NOT EXISTS backorder_items (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pedido_id       UUID NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  pedido_linea_id UUID NOT NULL REFERENCES pedido_lineas(id) ON DELETE CASCADE,
  sku             TEXT NOT NULL,
  qty_pendiente   INTEGER NOT NULL CHECK (qty_pendiente > 0),
  qty_cumplida    INTEGER NOT NULL DEFAULT 0 CHECK (qty_cumplida >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at     TIMESTAMPTZ,  -- NULL = abierto
  CONSTRAINT chk_backorder_balance CHECK (qty_cumplida <= qty_pendiente)
);

CREATE INDEX IF NOT EXISTS idx_backorder_pedido      ON backorder_items(pedido_id);
CREATE INDEX IF NOT EXISTS idx_backorder_sku_open    ON backorder_items(sku) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_backorder_created_at  ON backorder_items(created_at DESC);

-- Un pedido_linea_id en BO solo tiene 1 item activo.
CREATE UNIQUE INDEX IF NOT EXISTS uq_backorder_linea_open
  ON backorder_items(pedido_linea_id) WHERE resolved_at IS NULL;
