-- ============================================================
-- 040_migrations_checksum.sql
-- R24 P1.D-i §A — Columna checksum en _migrations para detectar drift
-- de contenido SQL aplicado vs disco.
--
-- Problema R23:
--   _migrations carece de checksum. El runner solo valida por nombre +
--   applied_at. Si una SQL historica se re-aplicara con contenido
--   modificado, no hay deteccion (idempotencia sintactica, NO de contenido).
--
-- Solucion:
--   Agregar columna checksum TEXT NULL (nullable para compatibilidad con
--   las 33 migraciones historicas ya aplicadas).
--
-- Backfill:
--   NO se hace backfill retroactivo. Las SQL 001-038 ya estan aplicadas;
--   calcular su hash HOY no prueba que coincida con el contenido ORIGINAL
--   aplicado (si alguien edito una SQL post-apply, el hash actual seria
--   consistente pero incorrecto). Preservar NULL = "unknown origin".
--   A partir de 040, el runner persiste checksum en cada apply nuevo.
--
-- Reverse migration (documentada, NO ejecutable):
--   ALTER TABLE _migrations DROP COLUMN checksum;
--   -- Riesgo: perder trazabilidad de drift detectado. Solo como undo
--   -- durante desarrollo si se decide revertir todo el esquema de checksum.
--   -- En PROD no ejecutar jamas: la columna es solo-add y no bloquea
--   -- ninguna query existente (NULL por default).
--
-- Idempotente (ADD COLUMN IF NOT EXISTS).
--
-- Defensivo contra setups de test que ejecutan los .sql del directorio
-- migrations/ directamente contra un pool sin pasar por `ensureMigrationsTable`
-- del runner: si la tabla `_migrations` todavia no existe (nunca se corrio el
-- runner), la creamos aqui con el shape canonico. En runs productivos el
-- runner ya llamo a ensureMigrationsTable y este bloque es no-op.
-- ============================================================

CREATE TABLE IF NOT EXISTS _migrations (
  name TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  checksum TEXT NULL
);

ALTER TABLE _migrations
  ADD COLUMN IF NOT EXISTS checksum TEXT NULL;

COMMENT ON COLUMN _migrations.checksum IS
  'R24 P1.D-i §A: sha256 hex (64 chars) del contenido del archivo .sql al momento del apply. NULL para migraciones pre-040 (historicas, origen incierto; no se backfillea). Runner compara checksum guardado vs disco al boot y loguea WARNING si hay mismatch. No bloquea apply (compat).';
