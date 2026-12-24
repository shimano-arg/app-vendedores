-- ============================================================
-- 038_f8_before_images_post_write_checksum.sql
-- R22 Frente B §6 — redisenio del checksum: PRE-write -> POST-write.
--
-- Critica R22 contra R21 (037):
--   R21 §7 definia row_checksum como sha256 del estado ANTES del write.
--   El rollback comparaba ese checksum contra el estado ACTUAL de la fila.
--   Problema: si F8 escribio y la fila quedo distinta al pre-write (el
--   caso NORMAL de un UPDATE), el checksum ya no matchea nunca con el
--   estado actual. Peor: una modificacion LEGITIMA de la propia migracion
--   (F8 cambiando valores) se confunde con un cambio comercial posterior.
--
-- Nuevo diseno R22:
--   A = pre-write state (before_state JSONB, ya existia como before_state)
--       - Lo que habia en la tabla antes del UPSERT.
--       - Se usa para RESTAURAR durante rollback (operation='update').
--   B = post-write checksum (sha256 del estado JUSTO DESPUES del write)
--       - Lo que F8 escribio, captured post-UPSERT antes del COMMIT.
--       - Se usa para VERIFICAR durante rollback: "sigue como F8 lo dejo?"
--
--   Durante rollback:
--     current_row = SELECT * FROM tbl WHERE pk = ...
--     current_checksum = sha256(canonical(current_row))
--     if current_checksum == B:  -> no hubo cambio comercial posterior
--                                   -> restaurar A (operation=update) o
--                                      DELETE row (operation=insert)
--     if current_checksum != B:  -> hubo cambio comercial posterior
--                                   -> QUARANTINE, NO sobrescribir.
--     if current_row == NULL (fue borrada):
--                                   -> para operation=insert: OK (ya DELETE-eada)
--                                   -> para operation=update: QUARANTINE
--                                      (la fila fue borrada post-F8, no
--                                       sabemos si fue intencional)
--     para operation=delete (F8 borro una fila):
--                                   -> pre_write_row_json preservado
--                                   -> post_write_checksum IS NULL (fue DELETE)
--                                   -> durante rollback:
--                                      if current_row == NULL: re-INSERT A
--                                      if current_row != NULL: QUARANTINE
--                                        (alguien re-inserto la fila
--                                         post-F8, no sobrescribir)
--
-- Nuevas columnas en migration_before_images:
--   pre_write_row_json  JSONB     — A (= antiguo before_state; conservamos
--                                   `before_state` tambien por back-compat).
--                                   NULL para operation='insert' (no habia fila).
--   post_write_checksum TEXT      — B (= sha256 hex del estado POST-write).
--                                   NULL para operation='delete'.
--   operation_sequence  BIGINT    — Orden intra-run para TOCTOU y multiples
--                                   UPSERTs. Primera captura preserva el
--                                   primer pre-image, pero la ultima
--                                   operation_sequence corresponde al
--                                   checksum actual.
--
-- Deprecacion:
--   `row_checksum` (R21/037) se mantiene por back-compat pero NO se usa
--   en el nuevo flow. El writer R22 escribe NULL en esa columna.
--   Rows pre-R22 mantienen su valor legacy; el rollback R22 las trata
--   como "sin post_write_checksum" (fallback deshabilitado para operation!=test).
--
-- Fallback timestamp (R20 §10):
--   R22 elimina el fallback timestamp para migraciones productivas
--   (operation != 'test'). Si post_write_checksum IS NULL para una
--   before-image que requeriria verificacion, lanza error explicito.
--
-- CHECK por operation:
--   - insert:  pre_write_row_json IS NULL + post_write_checksum NOT NULL
--   - update:  pre_write_row_json NOT NULL + post_write_checksum NOT NULL
--   - delete:  pre_write_row_json NOT NULL + post_write_checksum IS NULL
--
-- Agrega 'delete' al CHECK de operation (antes solo insert/update).
--
-- Idempotente (IF NOT EXISTS).
-- ============================================================

-- 1. Agrega columnas R22.
ALTER TABLE migration_before_images
  ADD COLUMN IF NOT EXISTS pre_write_row_json JSONB;

ALTER TABLE migration_before_images
  ADD COLUMN IF NOT EXISTS post_write_checksum TEXT
  CHECK (post_write_checksum IS NULL OR char_length(post_write_checksum) = 64);

ALTER TABLE migration_before_images
  ADD COLUMN IF NOT EXISTS operation_sequence BIGINT;

-- 2. Permitir operation='delete' sin romper rows previas.
--    Estrategia idempotente:
--      - Drop TODOS los CHECK sobre la columna operation (menos el R22).
--      - Add CHECK R22 explicito con nombre distinto.
DO $$
DECLARE
  cname TEXT;
  r22_exists BOOLEAN;
BEGIN
  -- Drop CUALQUIER CHECK del cual la columna operation forme parte,
  -- excepto el nuevo mbi_r22_operation_check si ya existe.
  FOR cname IN
    SELECT DISTINCT c.conname
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
     WHERE t.relname = 'migration_before_images'
       AND c.contype = 'c'
       AND a.attname = 'operation'
       AND c.conname <> 'mbi_r22_operation_check'
  LOOP
    EXECUTE format('ALTER TABLE migration_before_images DROP CONSTRAINT %I', cname);
  END LOOP;

  -- Add CHECK nuevo si no existe con el nombre R22.
  SELECT EXISTS (
    SELECT 1 FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
     WHERE t.relname = 'migration_before_images'
       AND c.conname = 'mbi_r22_operation_check'
  ) INTO r22_exists;
  IF NOT r22_exists THEN
    ALTER TABLE migration_before_images
      ADD CONSTRAINT mbi_r22_operation_check
      CHECK (operation IN ('insert', 'update', 'delete'));
  END IF;
END$$;

-- 3. Index para lookups por (table, pk, post_write_checksum).
--    Rollback R22 lo usa para verificar que current state matchea B.
CREATE INDEX IF NOT EXISTS idx_mbi_table_pk_post_checksum
  ON migration_before_images(table_name, (pk_json::text), post_write_checksum);

-- 4. Index para ordenar por operation_sequence (ultimo write del run).
CREATE INDEX IF NOT EXISTS idx_mbi_run_pk_sequence
  ON migration_before_images(run_id, table_name, (pk_json::text), operation_sequence DESC);

-- 5. CHECK de coherencia por operation.
--    Las rows pre-R22 (writer anterior) y las rows R22 recien INSERTadas
--    antes de que finalizePostWriteChecksum complete tienen
--    post_write_checksum IS NULL. Evaluamos coherencia RELAJADA en INSERT
--    (permitimos post NULL para insert/update) y RELAJADA a la vez para
--    deletes (post NULL + pre NOT NULL). El contrato ESTRICTO (post NOT
--    NULL post-finalize) lo valida el rollback en mode='production':
--    si al rollback post es NULL y operation != 'delete', throw.
--
--    Dicho de otra manera: esta CHECK es una red de seguridad de SHAPE
--    (no de completeness); la completeness la fuerza el runtime.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'mbi_r22_operation_coherence'
  ) THEN
    ALTER TABLE migration_before_images
      ADD CONSTRAINT mbi_r22_operation_coherence CHECK (
        -- Rows legacy pre-R22 (ambas NULL): ignoradas.
        (pre_write_row_json IS NULL AND post_write_checksum IS NULL)
        OR
        -- Row R22 insert: pre IS NULL siempre (operation=insert significa
        -- no habia fila). post puede ser NULL (pre-finalize) o NOT NULL (post-finalize).
        (operation = 'insert' AND pre_write_row_json IS NULL)
        OR
        -- Row R22 update: pre NOT NULL siempre. post puede ser NULL (pre-finalize)
        -- o NOT NULL (post-finalize).
        (operation = 'update' AND pre_write_row_json IS NOT NULL)
        OR
        -- Row R22 delete: pre NOT NULL + post NULL (definicion).
        (operation = 'delete' AND pre_write_row_json IS NOT NULL AND post_write_checksum IS NULL)
      );
  END IF;
END$$;

-- 6. Comentarios para auditoria.
COMMENT ON COLUMN migration_before_images.pre_write_row_json IS
  'R22 §6 columna A: estado completo de la fila ANTES del write (JSONB). NULL para operation=insert. Usado para RESTAURAR en rollback. Equivale a before_state (mantenido por back-compat).';

COMMENT ON COLUMN migration_before_images.post_write_checksum IS
  'R22 §6 columna B: sha256(canonical(row)) del estado POST-write, capturado JUSTO DESPUES del UPSERT dentro de la misma txn. NULL para operation=delete. Rollback: compara contra current_checksum; si matchea, restaurar A; si no, quarantine (cambio comercial posterior).';

COMMENT ON COLUMN migration_before_images.operation_sequence IS
  'R22 §6 orden intra-run para TOCTOU. En multiples UPSERTs del mismo run+pk (ON CONFLICT DO NOTHING preserva el primer pre_image), operation_sequence permite identificar el ULTIMO write cuyo post_write_checksum es el actual. Rollback: usa MAX(operation_sequence) para obtener el post_checksum vigente.';

COMMENT ON INDEX idx_mbi_table_pk_post_checksum IS
  'R22 §6: busqueda por (table, pk, post_write_checksum). Permite al rollback verificar que la fila destino sigue exactamente en el estado POST-write que F8 dejo.';

-- 7. Deprecar row_checksum (R21/037). Si la columna existe (R21 aplicada),
--    marcarla como DEPRECATED. Si NO existe (R21 no fue mergeada), seguimos
--    adelante: R22 no la necesita para operar.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'migration_before_images' AND column_name = 'row_checksum'
  ) THEN
    EXECUTE $cmd$
      COMMENT ON COLUMN migration_before_images.row_checksum IS
        'DEPRECATED R22: columna R21/037 que representaba checksum PRE-write. Reemplazada por post_write_checksum (R22 §6). Mantenida por back-compat con rows legacy. No usar en flow nuevo.'
    $cmd$;
  END IF;
END$$;
