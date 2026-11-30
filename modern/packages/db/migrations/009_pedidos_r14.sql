-- ============================================================
-- 009_pedidos_r14.sql
-- R14 Bloque B — extensiones al header de pedidos.
--
-- No crea una tabla paralela (invariante I7: un solo source of truth).
-- Agrega columnas sobre la tabla pedidos ya creada en 001_init.sql por
-- Bloque A: order_number, sync_batch_id, confirmed_at, source.
--
-- Idempotente: todas las ALTER usan IF NOT EXISTS.
-- ============================================================

ALTER TABLE pedidos
  ADD COLUMN IF NOT EXISTS order_number  BIGINT,
  ADD COLUMN IF NOT EXISTS sync_batch_id TEXT,
  ADD COLUMN IF NOT EXISTS confirmed_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS source        TEXT NOT NULL DEFAULT 'app'
    CHECK (source IN ('app','sap','asig','waitlist','reparto'));

-- Idempotencia por order_number (ver invariante I6). Nulls no cuentan.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pedidos_order_number
  ON pedidos(order_number) WHERE order_number IS NOT NULL;

-- Idempotencia por sync_batch_id (pedidos creados desde SAP batch).
CREATE UNIQUE INDEX IF NOT EXISTS uq_pedidos_sync_batch_id
  ON pedidos(sync_batch_id) WHERE sync_batch_id IS NOT NULL;

-- Index para queries por confirmed_at desc (Planner Kanban).
CREATE INDEX IF NOT EXISTS idx_pedidos_confirmed_at
  ON pedidos(confirmed_at DESC) WHERE confirmed_at IS NOT NULL;

-- ------------------------------------------------------------
-- Contador atómico de order_number (ver project_order_number_counter.md).
-- Precedente: el fix v913 de Firestore usaba runTransaction para
-- evitar ORDER duplicadas. En PG resolvemos con un SEQUENCE.
-- ------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS pedidos_order_number_seq
  START WITH 100000
  INCREMENT BY 1
  NO CYCLE;
