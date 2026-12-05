-- ============================================================
-- 041_asig_ttl.sql
-- R24 P11.H — TTLs sobre stock_asignado (legacy expireAsigLinesTTLCF).
--
-- Dos TTLs simultaneos:
--   1. RESERVA_TTL_DAYS=7 desde asig_at (soft TTL):
--      funcion pura lineReservesStockFisico decide al calcular
--      stock libre. No muta la fila; filtra al re-computar.
--   2. TTL_DAYS=60 desde asig_at (hard expire):
--      worker scheduled daily (03:00 ART) marca state='expired',
--      expired_at=NOW() y conserva las cantidades historicas.
--
-- Mapeo con tabla existente (011_stock_asignado.sql):
--   - asig_at   = assigned_at (ya existe TIMESTAMPTZ NOT NULL DEFAULT NOW()).
--   - state     = computado: NULL released_at + NULL expired_at = 'activo'.
--                 Preservamos released_at como viene; agregamos expired_at.
--   - Nota: no renombramos assigned_at -> asig_at para no romper el schema
--     existente ni el repo. En la regla TS usamos `asig_at` como alias.
--
-- Agregados:
--   - expired_at  TIMESTAMPTZ NULL  (default NULL = NO expirada).
--   - state       TEXT NOT NULL DEFAULT 'activo' CHECK IN ('activo','expired','released').
--     Mantiene source-of-truth explicito y evita computar estado por nulls.
--     'released' = released_at IS NOT NULL (reparto ya entrego o admin cancelo).
--     'expired'  = expired_at IS NOT NULL (TTL 60d).
--     'activo'   = ambos NULL.
--   - idx_stock_asignado_state_asig_at: filtra rapido TTL worker.
--
-- Tabla NUEVA: asig_ttl_log (audit del TTL worker).
--   - id              UUID PK
--   - asig_id         UUID FK stock_asignado(id) (no CASCADE: historial).
--   - fired_at        TIMESTAMPTZ (NOW() en el commit del worker).
--   - expired_at      TIMESTAMPTZ (igual a stock_asignado.expired_at).
--   - previous_state  TEXT (snapshot del state anterior, debe ser 'activo').
--
-- Invariante de conservacion:
--   la expiracion no borra qty_asignada ni qty_entregada. La reserva que
--   vuelve a libre es max(0, qty_asignada - qty_entregada), y state='expired'
--   es la fuente de verdad para que la fila deje de reservar.
-- ============================================================

-- 1) Agregar columnas si no existen.
ALTER TABLE stock_asignado
  ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ NULL;

ALTER TABLE stock_asignado
  ADD COLUMN IF NOT EXISTS state TEXT NOT NULL DEFAULT 'activo';

-- 2) CHECK constraint para state (idempotente).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_stock_asignado_state'
  ) THEN
    ALTER TABLE stock_asignado
      ADD CONSTRAINT chk_stock_asignado_state
      CHECK (state IN ('activo', 'expired', 'released'));
  END IF;
END$$;

-- 3) Backfill state a partir de columnas existentes.
--    released_at IS NOT NULL  -> 'released'
--    expired_at  IS NOT NULL  -> 'expired'
--    ambos NULL               -> 'activo' (default ya aplicado por ADD COLUMN).
UPDATE stock_asignado
  SET state = 'released'
  WHERE released_at IS NOT NULL AND state = 'activo';

UPDATE stock_asignado
  SET state = 'expired'
  WHERE expired_at IS NOT NULL AND state = 'activo';

-- 4) Indices para TTL worker (filtrado por state + asig_at).
CREATE INDEX IF NOT EXISTS idx_stock_asignado_state_asig_at
  ON stock_asignado(state, assigned_at)
  WHERE state = 'activo';

CREATE INDEX IF NOT EXISTS idx_stock_asignado_expired_at
  ON stock_asignado(expired_at)
  WHERE expired_at IS NOT NULL;

-- 5) Audit log del TTL worker.
CREATE TABLE IF NOT EXISTS asig_ttl_log (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asig_id        UUID NOT NULL REFERENCES stock_asignado(id) ON DELETE RESTRICT,
  fired_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expired_at     TIMESTAMPTZ NOT NULL,
  previous_state TEXT NOT NULL,
  CONSTRAINT chk_asig_ttl_log_previous_state
    CHECK (previous_state IN ('activo', 'expired', 'released'))
);

CREATE INDEX IF NOT EXISTS idx_asig_ttl_log_asig_id   ON asig_ttl_log(asig_id);
CREATE INDEX IF NOT EXISTS idx_asig_ttl_log_fired_at  ON asig_ttl_log(fired_at DESC);

-- Un (asig_id, expired_at) debe ser unico: idempotencia dura del worker.
-- Si el worker corre 2x el mismo dia y el asig cumple 60d, NO duplica row.
CREATE UNIQUE INDEX IF NOT EXISTS uq_asig_ttl_log_asig_expired
  ON asig_ttl_log(asig_id, expired_at);
