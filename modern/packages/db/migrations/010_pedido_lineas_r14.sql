-- ============================================================
-- 010_pedido_lineas_r14.sql
-- R14 Bloque B — extensión del modelo de líneas.
--
-- Agrega estado por línea (confirmed/BO/ASIG/invoiced/cancelled/recycled),
-- qty_open/qty_invoiced/qty_cancelled para split (ver invariante I2 y
-- src/pure/pedido-split.js del legacy).
-- ============================================================

ALTER TABLE pedido_lineas
  ADD COLUMN IF NOT EXISTS estado         TEXT NOT NULL DEFAULT 'pending'
    CHECK (estado IN ('pending','confirmed','backorder','asig','invoiced','cancelled','recycled')),
  ADD COLUMN IF NOT EXISTS qty_open       INTEGER,
  ADD COLUMN IF NOT EXISTS qty_invoiced   INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS qty_cancelled  INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS qty_recycled   INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS parent_line_id UUID
    REFERENCES pedido_lineas(id) ON DELETE SET NULL;

-- Backfill qty_open = cantidad para filas existentes (idempotente).
UPDATE pedido_lineas SET qty_open = cantidad WHERE qty_open IS NULL;

ALTER TABLE pedido_lineas
  ALTER COLUMN qty_open SET NOT NULL;

ALTER TABLE pedido_lineas
  ADD CONSTRAINT chk_pedido_lineas_qty_balance
    CHECK (qty_open + qty_invoiced + qty_cancelled + qty_recycled <= cantidad);

CREATE INDEX IF NOT EXISTS idx_pedido_lineas_estado
  ON pedido_lineas(estado);
CREATE INDEX IF NOT EXISTS idx_pedido_lineas_parent
  ON pedido_lineas(parent_line_id) WHERE parent_line_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pedido_lineas_sku_estado
  ON pedido_lineas(sku, estado);
