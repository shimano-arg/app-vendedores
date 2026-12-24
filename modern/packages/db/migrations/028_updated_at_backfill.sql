-- ============================================================
-- 028_updated_at_backfill.sql
-- R17 Frente A — Agregar columna updated_at + trigger set_updated_at
-- a tablas mutables que hoy carecen de ella.
--
-- Tablas objetivo (R17 §4 PR-028):
--   - pedido_lineas
--   - stock_asignado
--   - backorder_items              (nota: 012_backorder.sql la llama así)
--   - waitlist_items               (sub-tabla de waitlists; el header ya tiene)
--   - reparto_items                (idem: repartos ya tiene; los ítems no)
--
-- Las tablas append-only NO reciben trigger (invariante I: write-once):
--   - stock_reservations (R12), _migrations, forecast_point,
--     factura_referencias (ya tiene updated_at desde 024), client_buyer_stats_top_*
--
-- Idempotente (ADD COLUMN IF NOT EXISTS + DROP/CREATE TRIGGER).
-- ============================================================

-- ------------------------------------------------------------
-- pedido_lineas
-- ------------------------------------------------------------
ALTER TABLE pedido_lineas
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DROP TRIGGER IF EXISTS trg_pedido_lineas_updated_at ON pedido_lineas;
CREATE TRIGGER trg_pedido_lineas_updated_at BEFORE UPDATE ON pedido_lineas
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- stock_asignado
-- ------------------------------------------------------------
ALTER TABLE stock_asignado
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DROP TRIGGER IF EXISTS trg_stock_asignado_updated_at ON stock_asignado;
CREATE TRIGGER trg_stock_asignado_updated_at BEFORE UPDATE ON stock_asignado
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- backorder_items
-- ------------------------------------------------------------
ALTER TABLE backorder_items
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DROP TRIGGER IF EXISTS trg_backorder_items_updated_at ON backorder_items;
CREATE TRIGGER trg_backorder_items_updated_at BEFORE UPDATE ON backorder_items
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- waitlist_items (el header waitlists ya tenía updated_at).
-- ------------------------------------------------------------
ALTER TABLE waitlist_items
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DROP TRIGGER IF EXISTS trg_waitlist_items_updated_at ON waitlist_items;
CREATE TRIGGER trg_waitlist_items_updated_at BEFORE UPDATE ON waitlist_items
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- reparto_items (el header repartos ya tenía updated_at).
-- ------------------------------------------------------------
ALTER TABLE reparto_items
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DROP TRIGGER IF EXISTS trg_reparto_items_updated_at ON reparto_items;
CREATE TRIGGER trg_reparto_items_updated_at BEFORE UPDATE ON reparto_items
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON COLUMN pedido_lineas.updated_at IS
  'R17 §4 PR-028 — trigger set_updated_at() se dispara en cada UPDATE.';
