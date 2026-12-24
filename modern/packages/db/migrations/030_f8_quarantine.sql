-- ============================================================
-- 030_f8_quarantine.sql
-- R17 §10 — F8 implementacion real.
--
-- Quarantine append-only para registros rechazados durante F8:
--   - Validacion Zod falla (shape invalido).
--   - Orphan: FK no resuelve (vendorKey/cardCode/version_id).
--   - Dedup: se descarto por updatedAt anterior.
--
-- No descartar silenciosamente (R17 §10). El transformer empuja
-- a quarantine con razon categorizada + raw JSON para auditoria.
--
-- Advisory lock por run_id + legacy_firestore_id extendido a las
-- tablas Bloque B/C para habilitar rollback by run_id.
--
-- Idempotente (IF NOT EXISTS).
-- ============================================================

-- ------------------------------------------------------------
-- migration_quarantine
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS migration_quarantine (
  id               BIGSERIAL PRIMARY KEY,
  run_id           UUID NOT NULL,
  source_system    TEXT NOT NULL CHECK (source_system IN ('firestore','fixtures','emulator')),
  entity           TEXT NOT NULL CHECK (char_length(entity) BETWEEN 1 AND 64),
  source_doc_id    TEXT,
  reason_code      TEXT NOT NULL CHECK (reason_code IN (
    'zod_invalid',
    'fk_vendedor_missing',
    'fk_cliente_missing',
    'fk_forecast_run_missing',
    'fk_buyer_stats_missing',
    'fk_buyer_window_missing',
    'fk_visit_missing',
    'fk_cliente_optional_missing',
    'dedup_loser',
    'dup_natural_key',
    'event_too_old',
    'unknown_shape',
    'other'
  )),
  reason_detail    TEXT,
  raw_json         JSONB NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mq_run        ON migration_quarantine(run_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mq_entity     ON migration_quarantine(entity, reason_code);
CREATE INDEX IF NOT EXISTS idx_mq_source_doc ON migration_quarantine(source_system, source_doc_id);

-- ------------------------------------------------------------
-- source_updated_at + legacy_firestore_id en todas las tablas migrables
-- Bloque C. Permite:
--   (a) rollback por run_id usando legacy_firestore_id,
--   (b) proteccion contra eventos atrasados (trigger comun).
-- ------------------------------------------------------------
ALTER TABLE client_buyer_stats
  ADD COLUMN IF NOT EXISTS legacy_firestore_id TEXT,
  ADD COLUMN IF NOT EXISTS source_updated_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS f8_run_id           UUID;

ALTER TABLE forecast_run
  ADD COLUMN IF NOT EXISTS legacy_firestore_id TEXT,
  ADD COLUMN IF NOT EXISTS source_updated_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS f8_run_id           UUID;

ALTER TABLE targets
  ADD COLUMN IF NOT EXISTS source_updated_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS f8_run_id           UUID;

ALTER TABLE target_altas
  ADD COLUMN IF NOT EXISTS legacy_firestore_id TEXT,
  ADD COLUMN IF NOT EXISTS source_updated_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS f8_run_id           UUID;

ALTER TABLE visits
  ADD COLUMN IF NOT EXISTS legacy_firestore_id TEXT,
  ADD COLUMN IF NOT EXISTS source_updated_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS f8_run_id           UUID;

ALTER TABLE tasks
  ADD COLUMN IF NOT EXISTS legacy_firestore_id TEXT,
  ADD COLUMN IF NOT EXISTS source_updated_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS f8_run_id           UUID;

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS legacy_firestore_id TEXT,
  ADD COLUMN IF NOT EXISTS source_updated_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS f8_run_id           UUID;

-- Clientes/vendedores/productos/stock: solo f8_run_id (legacy_firestore_id
-- ya existe para pedidos; clientes.id y vendedores.id son el propio legacy).
ALTER TABLE clientes
  ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS f8_run_id         UUID;

ALTER TABLE vendedores
  ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS f8_run_id         UUID;

ALTER TABLE productos
  ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS f8_run_id         UUID;

ALTER TABLE pedidos
  ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS f8_run_id         UUID;

ALTER TABLE stock_snapshots
  ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS f8_run_id         UUID;

-- Indices para rollback rapido.
CREATE INDEX IF NOT EXISTS idx_clientes_f8_run      ON clientes(f8_run_id)      WHERE f8_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_vendedores_f8_run    ON vendedores(f8_run_id)    WHERE f8_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_productos_f8_run     ON productos(f8_run_id)     WHERE f8_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pedidos_f8_run       ON pedidos(f8_run_id)       WHERE f8_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stock_snap_f8_run    ON stock_snapshots(f8_run_id) WHERE f8_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_buyer_stats_f8_run   ON client_buyer_stats(f8_run_id) WHERE f8_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_forecast_run_f8_run  ON forecast_run(f8_run_id)  WHERE f8_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_targets_f8_run       ON targets(f8_run_id)       WHERE f8_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_target_altas_f8_run  ON target_altas(f8_run_id)  WHERE f8_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_visits_f8_run        ON visits(f8_run_id)        WHERE f8_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_f8_run         ON tasks(f8_run_id)         WHERE f8_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_f8_run ON notifications(f8_run_id) WHERE f8_run_id IS NOT NULL;

-- Unique por legacy_firestore_id cuando aplique (Bloque C).
CREATE UNIQUE INDEX IF NOT EXISTS uq_client_buyer_stats_legacy
  ON client_buyer_stats(legacy_firestore_id) WHERE legacy_firestore_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_forecast_run_legacy
  ON forecast_run(legacy_firestore_id) WHERE legacy_firestore_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_visits_legacy
  ON visits(legacy_firestore_id) WHERE legacy_firestore_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_tasks_legacy
  ON tasks(legacy_firestore_id) WHERE legacy_firestore_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_legacy
  ON notifications(legacy_firestore_id) WHERE legacy_firestore_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_target_altas_legacy
  ON target_altas(legacy_firestore_id) WHERE legacy_firestore_id IS NOT NULL;

-- ------------------------------------------------------------
-- Guard trigger generico: rechaza update si NEW.source_updated_at <
-- existing.source_updated_at. Se crea una vez (reusable).
--
-- Esta funcion asume que la tabla tiene columna source_updated_at.
-- Si la columna es NULL en existing, cualquier NEW gana.
-- Si NEW.source_updated_at es NULL, no bloquea (ej. backfills).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION f8_reject_old_source_updates() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.source_updated_at IS NOT NULL
     AND OLD.source_updated_at IS NOT NULL
     AND NEW.source_updated_at < OLD.source_updated_at THEN
    RAISE EXCEPTION
      'F8 event too old: new.source_updated_at=% < existing=% (tabla=%, run_id=%)',
      NEW.source_updated_at, OLD.source_updated_at, TG_TABLE_NAME, NEW.f8_run_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Aplicar trigger a cada tabla Bloque C (y clientes/productos como demo).
-- Idempotente via DROP IF EXISTS + CREATE.
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'clientes','vendedores','productos','pedidos','stock_snapshots',
    'client_buyer_stats','forecast_run','targets','target_altas',
    'visits','tasks','notifications'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_reject_old ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_reject_old BEFORE UPDATE ON %I ' ||
      'FOR EACH ROW EXECUTE FUNCTION f8_reject_old_source_updates()',
      tbl, tbl
    );
  END LOOP;
END $$;
