-- ============================================================
-- 039_sap_outbox_claim_token.sql
-- R24 P1.B — claim_token UUID + TTL para fencing fuerte del
-- worker SAP outbox.
--
-- Problema R23 abierto:
--   Un worker A que reclama un batch via UPDATE ... SET state='sent'
--   pero queda zombie (GC pause, timeout de red, crash blando sin
--   liberar locks) podia convivir con un worker B que luego tomaba
--   el mismo row via recovery (updated_at > inflightTtl). Si A resucita
--   tarde, hace un markAcknowledged (UPDATE ... state='acknowledged'
--   WHERE id = X) que NO distingue "mi claim" vs "claim de otro worker"
--   -> escribe sobre el trabajo de B. Riesgo: doble POST a SAP ya mitigado
--   por idempotency_key del adapter, pero el estado local queda inconsistente
--   (quien hizo el ack? attempts spurios).
--
-- Fencing fuerte:
--   claim_token UUID por reclamacion. Cada claim genera un UUID y lo
--   graba junto con claim_expires_at. markAcknowledged / markAmbiguous /
--   markFailed solo tienen efecto si `claim_token = $token` del caller.
--   Si otro worker reclamo mientras tanto (via recovery), su UUID
--   difiere y el UPDATE retorna 0 rows -> el worker original detecta
--   "ownership_mismatch" y abandona sin escribir.
--
-- Esta migracion es ADITIVA: 3 columnas nullables + constraint de
-- paridad + 2 indices parciales. Compat total con workers legacy que
-- no usen claim_token (todas las filas inician con NULL, igual que el
-- comportamiento pre-039). SAP_ADAPTER_ENABLED=false sigue valiendo
-- -- este cambio es solo de esquema + logica de worker, NO dispara
-- POSTs reales.
--
-- Reverse: ver bloque al final del archivo (comentado, no ejecutable
-- en forward migrate; aplicar manualmente desde un script de rollback).
-- ============================================================

-- 1. Columna claim_token: UUID generado por el worker al reclamar.
ALTER TABLE sap_outbox ADD COLUMN IF NOT EXISTS
  claim_token UUID NULL;

-- 2. Columna claim_expires_at: deadline del claim (UTC). Un cleanup
--    scheduled corre cada 60s y libera (claim_token=NULL,
--    claim_expires_at=NULL, state='pending') cualquier row con
--    claim_expires_at < NOW() -- es decir, worker zombie.
ALTER TABLE sap_outbox ADD COLUMN IF NOT EXISTS
  claim_expires_at TIMESTAMPTZ NULL;

-- 3. Columna claim_worker_id: identificador textual del worker que
--    reclamo. Util para debug y para logs correlacionados. No
--    determinante de ownership; la fuente de verdad es claim_token.
ALTER TABLE sap_outbox ADD COLUMN IF NOT EXISTS
  claim_worker_id TEXT NULL;

-- 4. Constraint de paridad: claim_token y claim_expires_at deben
--    estar los dos NULL o los dos NOT NULL. Previene estados
--    corruptos como "tengo token pero no expira nunca".
--    Nota: si la migracion se re-aplica, DROP+ADD para evitar el
--    "constraint already exists" porque ALTER TABLE ... ADD
--    CONSTRAINT no soporta IF NOT EXISTS en PG 15.
ALTER TABLE sap_outbox DROP CONSTRAINT IF EXISTS chk_claim_token_paired;
ALTER TABLE sap_outbox ADD CONSTRAINT chk_claim_token_paired
  CHECK ((claim_token IS NULL) = (claim_expires_at IS NULL));

-- 5. Indice parcial para el cleanup scheduled: busca rows cuyo
--    claim ya expiro. Evita full-scan de la tabla.
--    Nota: PG no acepta NOW() en el WHERE de indice parcial
--    (funcion no immutable); el indice se define solo sobre
--    "tiene token" y el cleanup filtra por claim_expires_at < NOW()
--    en runtime. El planner va a usar el indice igualmente.
CREATE INDEX IF NOT EXISTS idx_sap_outbox_claim_expired
  ON sap_outbox(claim_expires_at)
  WHERE claim_token IS NOT NULL;

-- 6. Indice parcial para busqueda por worker: util para ops / debug
--    ("que claim tiene el worker X ahora mismo?").
CREATE INDEX IF NOT EXISTS idx_sap_outbox_claim_worker
  ON sap_outbox(claim_worker_id, claim_expires_at)
  WHERE claim_token IS NOT NULL;

-- ============================================================
-- Reverse (NO ejecutar en forward; documentado para rollback).
--
-- DROP INDEX IF EXISTS idx_sap_outbox_claim_worker;
-- DROP INDEX IF EXISTS idx_sap_outbox_claim_expired;
-- ALTER TABLE sap_outbox DROP CONSTRAINT IF EXISTS chk_claim_token_paired;
-- ALTER TABLE sap_outbox DROP COLUMN IF EXISTS claim_worker_id;
-- ALTER TABLE sap_outbox DROP COLUMN IF EXISTS claim_expires_at;
-- ALTER TABLE sap_outbox DROP COLUMN IF EXISTS claim_token;
--
-- Rollback seguro porque:
--   - Las 3 columnas son NULL en todos los rows legacy.
--   - Los indices son parciales y no bloquean updates.
--   - El constraint solo se evalua en INSERT/UPDATE: filas viejas
--     con NULL en ambos pasan trivialmente.
-- ============================================================
