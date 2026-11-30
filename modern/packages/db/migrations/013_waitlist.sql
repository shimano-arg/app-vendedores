-- ============================================================
-- 013_waitlist.sql
-- Lista de Espera: pre-carga del vendedor, NO reserva stock (I3).
-- Se materializa en pedidos al confirmar.
-- ============================================================

CREATE TABLE IF NOT EXISTS waitlists (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendedor_id    TEXT NOT NULL REFERENCES vendedores(id) ON DELETE RESTRICT,
  cliente_id     TEXT NOT NULL REFERENCES clientes(id)   ON DELETE RESTRICT,
  notas          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  materialized_pedido_id UUID REFERENCES pedidos(id) ON DELETE SET NULL,
  materialized_at TIMESTAMPTZ,
  CONSTRAINT chk_waitlist_materialized_coherent CHECK (
    (materialized_pedido_id IS NULL AND materialized_at IS NULL)
    OR (materialized_pedido_id IS NOT NULL AND materialized_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_waitlists_vendedor ON waitlists(vendedor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_waitlists_cliente  ON waitlists(cliente_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_waitlists_open     ON waitlists(created_at DESC) WHERE materialized_pedido_id IS NULL;

DROP TRIGGER IF EXISTS trg_waitlists_updated_at ON waitlists;
CREATE TRIGGER trg_waitlists_updated_at BEFORE UPDATE ON waitlists
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- waitlist_items
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS waitlist_items (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  waitlist_id     UUID NOT NULL REFERENCES waitlists(id) ON DELETE CASCADE,
  sku             TEXT NOT NULL,
  cantidad        INTEGER NOT NULL CHECK (cantidad > 0),
  precio_unitario NUMERIC(14,2) NOT NULL CHECK (precio_unitario >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_waitlist_items_waitlist ON waitlist_items(waitlist_id);
CREATE INDEX IF NOT EXISTS idx_waitlist_items_sku      ON waitlist_items(sku);
