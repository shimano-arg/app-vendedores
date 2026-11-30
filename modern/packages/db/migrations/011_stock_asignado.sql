-- ============================================================
-- 011_stock_asignado.sql
-- Reservas manuales de stock (admin → pedido).
-- Ver invariante I9: estado 'asig' viene de asignación manual.
-- ============================================================

CREATE TABLE IF NOT EXISTS stock_asignado (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pedido_id       UUID NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  pedido_linea_id UUID NOT NULL REFERENCES pedido_lineas(id) ON DELETE CASCADE,
  sku             TEXT NOT NULL,
  deposito        TEXT NOT NULL DEFAULT '11',
  qty_asignada    INTEGER NOT NULL CHECK (qty_asignada > 0),
  qty_entregada   INTEGER NOT NULL DEFAULT 0 CHECK (qty_entregada >= 0),
  assigned_by     TEXT NOT NULL,              -- userId del admin
  assigned_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  released_at     TIMESTAMPTZ,                -- NULL = activa
  CONSTRAINT chk_stock_asignado_qty_balance
    CHECK (qty_entregada <= qty_asignada)
);

CREATE INDEX IF NOT EXISTS idx_stock_asignado_pedido      ON stock_asignado(pedido_id);
CREATE INDEX IF NOT EXISTS idx_stock_asignado_sku_active  ON stock_asignado(sku) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_stock_asignado_assigned_at ON stock_asignado(assigned_at DESC);

-- Un pedido_linea_id activo solo puede tener 1 asignación activa (no duplicar).
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_asignado_linea_active
  ON stock_asignado(pedido_linea_id) WHERE released_at IS NULL;
