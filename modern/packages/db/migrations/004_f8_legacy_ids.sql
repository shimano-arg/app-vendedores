-- ============================================================
-- 004_f8_legacy_ids.sql
-- F8 R14 §12: traceability + migration_log.
-- Idempotente (IF NOT EXISTS). Solo DDL; no mueve datos.
-- ============================================================

-- migration_log: observable run tracking. Append-only.
CREATE TABLE IF NOT EXISTS migration_log (
  id             BIGSERIAL PRIMARY KEY,
  run_id         UUID NOT NULL,
  collection     TEXT NOT NULL,
  op             TEXT NOT NULL CHECK (op IN ('pre_check','migrate','post_check','rollback')),
  severity       TEXT NOT NULL CHECK (severity IN ('INFO','WARN','ERROR')),
  message        TEXT,
  payload        JSONB,
  count_fs       INTEGER,
  count_pg       INTEGER,
  skipped_count  INTEGER,
  checksum_fs    TEXT,
  checksum_pg    TEXT,
  started_at     TIMESTAMPTZ,
  ended_at       TIMESTAMPTZ,
  duration_ms    INTEGER GENERATED ALWAYS AS (
    CASE
      WHEN started_at IS NOT NULL AND ended_at IS NOT NULL
      THEN GREATEST(0, (EXTRACT(EPOCH FROM (ended_at - started_at)) * 1000)::INTEGER)
      ELSE NULL
    END
  ) STORED,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_migration_log_run      ON migration_log(run_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_migration_log_coll_sev ON migration_log(collection, severity, created_at DESC);

-- pedidos + pedido_lineas: legacy_firestore_id para traceability post-migracion.
ALTER TABLE pedidos        ADD COLUMN IF NOT EXISTS legacy_firestore_id TEXT;
ALTER TABLE pedido_lineas  ADD COLUMN IF NOT EXISTS legacy_firestore_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_pedidos_legacy_id
  ON pedidos(legacy_firestore_id) WHERE legacy_firestore_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_pedido_lineas_legacy_id
  ON pedido_lineas(legacy_firestore_id) WHERE legacy_firestore_id IS NOT NULL;
