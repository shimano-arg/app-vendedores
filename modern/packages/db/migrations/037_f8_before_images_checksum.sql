-- ============================================================
-- 037_f8_before_images_checksum.sql
-- R21 Frente B §7 — optimistic lock por checksum de fila.
--
-- Problema R20 §10:
--   El rollback detecta modificaciones comerciales post-captura
--   comparando `updated_at` de la fila destino contra el maximo
--   `created_at` de before-images F8 del mismo pk. La tolerancia
--   `commercialModToleranceMs` (default 2000 ms) absorbe los upserts
--   intra-run del propio F8. Consecuencias:
--     1. Una modificacion comercial que ocurra dentro de la ventana
--        de 2 s (ej: alta masiva con script externo al pipeline) se
--        asume F8 y el rollback la pisa.
--     2. Tablas sin columna `updated_at` (forecast_point, notifications
--        hoy) no son protegibles por el check temporal: el rollback
--        no tiene como detectar escrituras directas.
--     3. Un trigger set_updated_at desincronizado deja el check ciego.
--
-- Solucion R21 §7 — checksum de fila como optimistic lock:
--   A. Nueva columna migration_before_images.row_checksum TEXT.
--      Valor: sha256(canonicalJson(row_snapshot)) donde row_snapshot
--      es el estado de la fila ANTES del write que genero la before-image.
--      Para operation='insert' row_checksum IS NULL (no habia fila).
--   B. Pre-rollback: computar checksum actual de la fila destino
--      (si existe). Si current_checksum != row_checksum -> la fila fue
--      modificada por alguien que no respeto el before-image -> SKIP +
--      quarantine (independiente de timestamps).
--   C. Fallback timestamp (R20 §10) solo cuando la tabla NO tiene
--      row_checksum capturado (back-compat con rows pre-037) o cuando
--      la operation es 'insert' sin checksum previo.
--
-- Este cambio es compatible hacia atras:
--   - La columna es NULLABLE y sin DEFAULT (no afecta rows R20 pre-037).
--   - Rows nuevas insertadas por R21 writer traen row_checksum.
--   - Rollback usa checksum cuando esta disponible, cae al check
--     timestamp R20 §10 cuando no lo esta.
--
-- Idempotente (IF NOT EXISTS).
-- ============================================================

-- 1. Agrega columna row_checksum si no existe.
--    NULL = fila capturada antes de R21 (back-compat) o operation='insert'.
ALTER TABLE migration_before_images
  ADD COLUMN IF NOT EXISTS row_checksum TEXT
  CHECK (row_checksum IS NULL OR char_length(row_checksum) = 64);

-- 2. Index para lookups por (table_name, pk, checksum).
--    Usado en el pre-rollback para buscar la before-image que matchea
--    el estado actual (si existe) y descartar las que no.
CREATE INDEX IF NOT EXISTS idx_mbi_table_pk_checksum
  ON migration_before_images(table_name, (pk_json::text), row_checksum);

-- 3. Comentarios para auditoria.
-- Nota: COMMENT ON ... IS requiere un string literal unico (no acepta ||
-- en ese contexto), por lo que los comentarios van en una sola linea.
COMMENT ON COLUMN migration_before_images.row_checksum IS
  'R21 §7: SHA-256 del estado de la fila ANTES del write que genero la before-image. Calculado sobre JSON canonico (keys ordenadas alfabeticamente, sin whitespace). NULL para operation=''insert'' (no habia fila previa) o rows pre-R21 (back-compat). El rollback usa este checksum como optimistic lock: si el checksum actual difiere, la fila fue modificada fuera del pipeline F8 y va a quarantine.';

COMMENT ON INDEX idx_mbi_table_pk_checksum IS
  'R21 §7: busqueda por (table, pk, row_checksum). Permite al rollback verificar rapido si la fila destino aun matchea el estado capturado.';
