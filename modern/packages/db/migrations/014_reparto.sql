-- ============================================================
-- 014_reparto.sql
-- Reparto logístico: consume stock_asignado (I4). NO vende, no emite factura.
-- ============================================================

CREATE TABLE IF NOT EXISTS repartos (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ruta          TEXT NOT NULL,                 -- ej. 'CABA-01'
  chofer_id     TEXT,                          -- opcional
  fecha_salida  DATE NOT NULL,
  state         TEXT NOT NULL DEFAULT 'planificado'
    CHECK (state IN ('planificado','en_ruta','entregado','cancelado')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_repartos_state ON repartos(state);
CREATE INDEX IF NOT EXISTS idx_repartos_fecha ON repartos(fecha_salida DESC);

DROP TRIGGER IF EXISTS trg_repartos_updated_at ON repartos;
CREATE TRIGGER trg_repartos_updated_at BEFORE UPDATE ON repartos
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- reparto_items: filas que apuntan a stock_asignado.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reparto_items (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reparto_id         UUID NOT NULL REFERENCES repartos(id) ON DELETE CASCADE,
  stock_asignado_id  UUID NOT NULL REFERENCES stock_asignado(id) ON DELETE RESTRICT,
  qty_a_entregar     INTEGER NOT NULL CHECK (qty_a_entregar > 0),
  qty_entregada      INTEGER NOT NULL DEFAULT 0 CHECK (qty_entregada >= 0),
  entregado_at       TIMESTAMPTZ,
  CONSTRAINT chk_reparto_items_balance CHECK (qty_entregada <= qty_a_entregar)
);

CREATE INDEX IF NOT EXISTS idx_reparto_items_reparto ON reparto_items(reparto_id);
CREATE INDEX IF NOT EXISTS idx_reparto_items_sa      ON reparto_items(stock_asignado_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_reparto_items_sa_open
  ON reparto_items(stock_asignado_id) WHERE entregado_at IS NULL;
