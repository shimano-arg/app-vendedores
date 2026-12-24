-- ============================================================
-- 026_sync_fields.sql
-- R17 Frente A PR-026 — Campos de frescura / sync tracking.
--
-- Agrega a clientes/productos/vendedores un set uniforme:
--   source_system TEXT NOT NULL DEFAULT 'sap'
--   source_updated_at TIMESTAMPTZ                -- última mutación origen
--   synced_at TIMESTAMPTZ                        -- NULL hasta primer sync OK
--   sync_status TEXT NOT NULL DEFAULT 'unknown'  -- NO 'ok' (R17 §4 PR-026)
--     CHECK IN ('unknown','pending','ok','stale','error','disabled')
--   checksum TEXT
--
-- CRÍTICO (R17 §4 PR-026):
--   - Estado inicial = 'unknown'. Marcar 'ok' sin evidencia induce
--     falsos positivos en el health dashboard (precedente: feedback
--     datos_seguros_antes_codear).
--   - synced_at = NULL (no NOW()) por la misma razón.
--   - Trigger prevent-overwrite: new.source_updated_at < existing →
--     write se ignora silenciosamente (upsert idempotente).
--
-- Idempotente.
-- ============================================================

-- ------------------------------------------------------------
-- Función reusable: aplica los 5 campos de sync con defaults seguros.
-- Postgres no permite macros; replicamos el bloque en 3 ALTER TABLE.
-- ------------------------------------------------------------

-- clientes
ALTER TABLE clientes
  ADD COLUMN IF NOT EXISTS source_system      TEXT NOT NULL DEFAULT 'sap',
  ADD COLUMN IF NOT EXISTS source_updated_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS synced_at          TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sync_status        TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS checksum           TEXT;

ALTER TABLE clientes
  DROP CONSTRAINT IF EXISTS chk_clientes_sync_status;
ALTER TABLE clientes
  ADD CONSTRAINT chk_clientes_sync_status
    CHECK (sync_status IN ('unknown','pending','ok','stale','error','disabled'));

ALTER TABLE clientes
  DROP CONSTRAINT IF EXISTS chk_clientes_source_system;
ALTER TABLE clientes
  ADD CONSTRAINT chk_clientes_source_system
    CHECK (source_system IN ('sap','firestore','app','manual','bq'));

CREATE INDEX IF NOT EXISTS idx_clientes_sync_status ON clientes(sync_status);
CREATE INDEX IF NOT EXISTS idx_clientes_synced_at   ON clientes(synced_at DESC NULLS LAST);

-- productos
ALTER TABLE productos
  ADD COLUMN IF NOT EXISTS source_system      TEXT NOT NULL DEFAULT 'sap',
  ADD COLUMN IF NOT EXISTS source_updated_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS synced_at          TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sync_status        TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS checksum           TEXT;

ALTER TABLE productos
  DROP CONSTRAINT IF EXISTS chk_productos_sync_status;
ALTER TABLE productos
  ADD CONSTRAINT chk_productos_sync_status
    CHECK (sync_status IN ('unknown','pending','ok','stale','error','disabled'));

ALTER TABLE productos
  DROP CONSTRAINT IF EXISTS chk_productos_source_system;
ALTER TABLE productos
  ADD CONSTRAINT chk_productos_source_system
    CHECK (source_system IN ('sap','firestore','app','manual','bq'));

CREATE INDEX IF NOT EXISTS idx_productos_sync_status ON productos(sync_status);
CREATE INDEX IF NOT EXISTS idx_productos_synced_at   ON productos(synced_at DESC NULLS LAST);

-- vendedores
ALTER TABLE vendedores
  ADD COLUMN IF NOT EXISTS source_system      TEXT NOT NULL DEFAULT 'sap',
  ADD COLUMN IF NOT EXISTS source_updated_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS synced_at          TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sync_status        TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS checksum           TEXT;

ALTER TABLE vendedores
  DROP CONSTRAINT IF EXISTS chk_vendedores_sync_status;
ALTER TABLE vendedores
  ADD CONSTRAINT chk_vendedores_sync_status
    CHECK (sync_status IN ('unknown','pending','ok','stale','error','disabled'));

ALTER TABLE vendedores
  DROP CONSTRAINT IF EXISTS chk_vendedores_source_system;
ALTER TABLE vendedores
  ADD CONSTRAINT chk_vendedores_source_system
    CHECK (source_system IN ('sap','firestore','app','manual','bq'));

CREATE INDEX IF NOT EXISTS idx_vendedores_sync_status ON vendedores(sync_status);

-- ------------------------------------------------------------
-- sync_runs: bitácora de ejecuciones del sync (clientes/productos/
-- vendedores/...). delta_mode TRUE indica sync incremental.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_runs (
  id              SERIAL PRIMARY KEY,
  source_system   TEXT NOT NULL CHECK (source_system IN ('sap','firestore','app','manual','bq')),
  target_table    TEXT NOT NULL CHECK (char_length(target_table) BETWEEN 1 AND 64),
  started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at     TIMESTAMPTZ,
  rows_inserted   INTEGER NOT NULL DEFAULT 0 CHECK (rows_inserted >= 0),
  rows_updated    INTEGER NOT NULL DEFAULT 0 CHECK (rows_updated  >= 0),
  rows_skipped    INTEGER NOT NULL DEFAULT 0 CHECK (rows_skipped  >= 0),
  rows_errored    INTEGER NOT NULL DEFAULT 0 CHECK (rows_errored  >= 0),
  checksum_match  BOOLEAN,
  status          TEXT NOT NULL DEFAULT 'running'
                  CHECK (status IN ('running','ok','partial','failed','aborted')),
  delta_mode      BOOLEAN NOT NULL DEFAULT FALSE,
  error_message   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_target_started
  ON sync_runs(target_table, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_runs_status
  ON sync_runs(status, started_at DESC);

-- ------------------------------------------------------------
-- Trigger prevent-overwrite: si NEW.source_updated_at < existing
-- source_updated_at, se SALTA la mutación silenciosamente devolviendo
-- OLD (no NEW). Implementamos BEFORE UPDATE para que el UPDATE
-- quede como no-op idempotente.
--
-- Se aplica solo cuando ambos source_updated_at son NOT NULL. Si el
-- origen declara un timestamp más viejo, lo ignoramos.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION prevent_stale_sync_overwrite() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.source_updated_at IS NULL OR OLD.source_updated_at IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.source_updated_at < OLD.source_updated_at THEN
    -- Preservar el registro existente (no es un error; es idempotencia).
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_clientes_prevent_stale ON clientes;
CREATE TRIGGER trg_clientes_prevent_stale
  BEFORE UPDATE OF source_updated_at ON clientes
  FOR EACH ROW EXECUTE FUNCTION prevent_stale_sync_overwrite();

DROP TRIGGER IF EXISTS trg_productos_prevent_stale ON productos;
CREATE TRIGGER trg_productos_prevent_stale
  BEFORE UPDATE OF source_updated_at ON productos
  FOR EACH ROW EXECUTE FUNCTION prevent_stale_sync_overwrite();

DROP TRIGGER IF EXISTS trg_vendedores_prevent_stale ON vendedores;
CREATE TRIGGER trg_vendedores_prevent_stale
  BEFORE UPDATE OF source_updated_at ON vendedores
  FOR EACH ROW EXECUTE FUNCTION prevent_stale_sync_overwrite();

COMMENT ON COLUMN clientes.sync_status IS
  'R17 §4 PR-026 — Default ''unknown''. NUNCA inicializar en ''ok'' sin evidencia (falsos positivos en health dashboard).';
COMMENT ON COLUMN clientes.synced_at IS
  'R17 §4 PR-026 — NULL hasta primer sync OK. NO usar NOW() como default.';
COMMENT ON FUNCTION prevent_stale_sync_overwrite() IS
  'R17 §4 PR-026 — Guard idempotencia: new.source_updated_at < existing retorna OLD.';
