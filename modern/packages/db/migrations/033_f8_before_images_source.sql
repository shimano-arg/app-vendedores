-- ============================================================
-- 033_f8_before_images_source.sql
-- R19 Frente C — refuerza integridad F8.
--
-- Cambios respecto a 031:
--   1. Agrega columna `source` a migration_before_images.
--      Permite distinguir ops de la migracion F8 (source='f8-migration')
--      de cualquier otra escritura append-only que use la misma tabla.
--      El rollback filtra por source = 'f8-migration' para NO revertir
--      ops comerciales que puedan convivir en la misma tabla.
--      DEFAULT 'f8-migration' hace back-compat con filas pre-033.
--   2. UNIQUE (run_id, table_name, pk_json) para garantizar
--      append-only PERO una sola before-image por (run_id, pk).
--      Si varios UPDATE del mismo run tocan el mismo registro, la
--      PRIMERA captura preserva el estado PRE-run (que es el genuino);
--      los UPSERTs siguientes ven rowcount=0 en captureBeforeImages
--      y lo tratan como no-op.
--      NOTA: INSERT ... ON CONFLICT DO NOTHING en el writer garantiza
--      que no explote el UNIQUE constraint.
--
-- Idempotente (IF NOT EXISTS). Back-compat total: valores default
-- cubren filas pre-033 y codigo que no setee source.
-- ============================================================

-- 1. Agrega columna source si no existe.
ALTER TABLE migration_before_images
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'f8-migration'
  CHECK (char_length(source) BETWEEN 1 AND 64);

-- 2. Index secundario para filtrar por source.
CREATE INDEX IF NOT EXISTS idx_mbi_source
  ON migration_before_images(source, run_id);

-- 3. UNIQUE (run_id, table_name, pk_json): append-only pero una sola
--    before-image por (run_id, pk). Esta es la clave R19 §6 problema 3:
--    multiples UPDATES del mismo run deben restaurar el estado PRE-primer-update.
--
--    Usamos pk_json::text en el unique porque jsonb equality en PG
--    normaliza el objeto; esto previene duplicados por orden de keys.
--
--    Nota: un UNIQUE sobre JSONB directamente no esta soportado como
--    expression index facilmente; usamos text cast consistente con el
--    index existente idx_mbi_table_pk.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = ANY (current_schemas(false))
       AND indexname = 'uq_mbi_run_table_pk'
  ) THEN
    EXECUTE $cmd$
      CREATE UNIQUE INDEX uq_mbi_run_table_pk
        ON migration_before_images(run_id, table_name, (pk_json::text))
    $cmd$;
  END IF;
END$$;

-- 4. Comentarios para auditoria.
COMMENT ON COLUMN migration_before_images.source IS
  'R19 Frente C §6 problema 4: discriminador de escritura. Valor canonico ' ||
  '"f8-migration" (rollback filtra por este). Permite ops comerciales ' ||
  'convivir en la misma tabla si alguna vez se amplia el uso.';

COMMENT ON INDEX uq_mbi_run_table_pk IS
  'R19 Frente C §6 problema 3: una sola before-image por (run_id, pk). ' ||
  'captureBeforeImages usa INSERT ... ON CONFLICT DO NOTHING; multiples ' ||
  'UPDATES del mismo run preservan el estado PRE-primer-update.';
