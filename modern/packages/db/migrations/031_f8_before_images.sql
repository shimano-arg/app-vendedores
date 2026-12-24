-- ============================================================
-- 031_f8_before_images.sql
-- R18 §6 — rollback seguro para F8.
--
-- Problema R17: rollbackByRunId hacia DELETE WHERE f8_run_id = run_id
-- sin distinguir entre filas INSERTADAS por la migracion y filas
-- preexistentes que fueron ACTUALIZADAS. El UPDATE marcaba la fila
-- con f8_run_id del run, por lo que un rollback terminaba BORRANDO
-- esos registros preexistentes (perdida de datos).
--
-- Solucion: antes de cada escritura, capturar el estado previo en
-- migration_before_images (append-only). El rollback reproduce el
-- estado original: DELETE si fue INSERT, UPDATE restore si fue UPDATE.
--
-- Optimistic lock: el rollback NO sobreescribe filas modificadas
-- post-migracion por otro proceso (detecta conflicto y manda a
-- migration_quarantine con reason_code='rollback_conflict').
--
-- Append-only: nunca UPDATE/DELETE sobre esta tabla. created_at
-- define orden temporal; id SERIAL para cursor.
--
-- Idempotente (IF NOT EXISTS).
-- ============================================================

-- ------------------------------------------------------------
-- migration_before_images
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS migration_before_images (
  id              BIGSERIAL PRIMARY KEY,
  run_id          UUID NOT NULL,
  table_name      TEXT NOT NULL CHECK (char_length(table_name) BETWEEN 1 AND 64),
  pk_json         JSONB NOT NULL,                -- clave primaria serializada
  before_state    JSONB,                         -- NULL si operation='insert'
  operation       TEXT NOT NULL CHECK (operation IN ('insert', 'update')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index por (run_id, table_name): usado por rollbackByRunId para
-- recorrer en orden inverso temporal.
CREATE INDEX IF NOT EXISTS idx_mbi_run_table
  ON migration_before_images(run_id, table_name, id DESC);

-- Index por (table_name, pk_json): usado para detectar modificaciones
-- post-migracion (si hay un before_image mas reciente con id > this.id,
-- otro run modifico el registro).
CREATE INDEX IF NOT EXISTS idx_mbi_table_pk
  ON migration_before_images(table_name, (pk_json::text));

-- ------------------------------------------------------------
-- reason_code adicional en migration_quarantine
-- Extiende el CHECK existente para aceptar 'rollback_conflict'.
-- NO se puede hacer "ALTER CHECK IF NOT EXISTS" portable, asi que
-- lo recreamos: drop + add.
-- ------------------------------------------------------------
DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  SELECT conname INTO constraint_name
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
   WHERE t.relname = 'migration_quarantine'
     AND c.contype = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%reason_code%'
   LIMIT 1;

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE migration_quarantine DROP CONSTRAINT %I', constraint_name);
  END IF;

  ALTER TABLE migration_quarantine
    ADD CONSTRAINT migration_quarantine_reason_code_check
    CHECK (reason_code IN (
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
      'rollback_conflict',
      'other'
    ));
END$$;

-- ------------------------------------------------------------
-- Comentarios para auditoria.
-- ------------------------------------------------------------
COMMENT ON TABLE migration_before_images IS
  'R18 §6: append-only snapshot del estado previo antes de cada UPSERT F8. Permite rollback seguro que distingue INSERT (delete) de UPDATE (restore).';

COMMENT ON COLUMN migration_before_images.operation IS
  '"insert" si la fila no existia (before_state=NULL); "update" si existia (before_state=JSONB completo previo).';

COMMENT ON COLUMN migration_before_images.pk_json IS
  'Clave primaria serializada como JSONB para soportar PKs compuestas. Ej: {"id":"X"} o {"card_code":"C","window_months":12}.';
