-- ============================================================
-- 032_sap_outbox.sql
-- R18 Frente C — SAP Transactional Outbox (SIMULADO).
--
-- Patron Transactional Outbox:
--   La API escribe el estado de negocio + una fila en sap_outbox
--   dentro de la MISMA transaccion. Un worker drena la outbox,
--   llama al adapter SAP (MOCK en R18, no hay HTTP real), y marca
--   el estado (sent | acknowledged | failed | ambiguous).
--
-- Invariantes:
--   - (aggregate_type, aggregate_id, event_type) UNIQUE idempotente
--     a nivel insert. Si un confirm pedido se re-dispara, el outbox
--     NO se duplica.
--   - state transitions:
--       pending -> sent (en-vuelo al adapter)
--       sent    -> acknowledged (respuesta OK + doc_num)
--       sent    -> failed       (error no reintentable)
--       sent    -> ambiguous    (timeout / sin respuesta clara)
--       ambiguous -> acknowledged (reconciliado via idempotency key)
--       ambiguous -> failed      (reconciliado como error)
--   - attempts bounded [0, 32].
--   - processed_at NOT NULL cuando state in ('acknowledged','failed').
--   - ambiguous permite processed_at NULL (sigue reintentable).
--
-- Seguridad:
--   - NO se escribe a SAP real desde este scope. Adapter MOCK
--     documentado en src/sap/adapter.ts.
--   - sap_response se guarda JSONB libre (incluyendo errores),
--     pero el worker NUNCA loggea PII cliente.
-- ============================================================

CREATE TABLE IF NOT EXISTS sap_outbox (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  aggregate_type     TEXT NOT NULL CHECK (aggregate_type IN (
    'pedido',
    'nota_credito',
    'alta_cliente',
    'reparto'
  )),
  aggregate_id       TEXT NOT NULL CHECK (char_length(aggregate_id) BETWEEN 1 AND 128),
  event_type         TEXT NOT NULL CHECK (event_type IN (
    'pedido_confirmed',
    'pedido_cancelled',
    'nota_credito_created',
    'alta_cliente_approved',
    'reparto_dispatched'
  )),

  payload            JSONB NOT NULL,

  state              TEXT NOT NULL DEFAULT 'pending'
                     CHECK (state IN ('pending','sent','acknowledged','failed','ambiguous')),

  attempts           INTEGER NOT NULL DEFAULT 0
                     CHECK (attempts >= 0 AND attempts <= 32),

  last_error         TEXT CHECK (last_error IS NULL OR char_length(last_error) BETWEEN 1 AND 2000),
  sap_doc_num        BIGINT,
  sap_response       JSONB,
  idempotency_key    TEXT NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),

  next_retry_at      TIMESTAMPTZ,
  processed_at       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Invariantes de estado.
  CONSTRAINT sap_outbox_ack_requires_processed
    CHECK ((state = 'acknowledged') = (processed_at IS NOT NULL AND sap_doc_num IS NOT NULL)),
  CONSTRAINT sap_outbox_failed_requires_processed
    CHECK (NOT (state = 'failed' AND processed_at IS NULL)),
  CONSTRAINT sap_outbox_pending_zero_doc
    CHECK (NOT (state = 'pending' AND sap_doc_num IS NOT NULL))
);

-- Idempotencia al insert: un mismo (aggregate, id, event) solo entra una vez.
CREATE UNIQUE INDEX IF NOT EXISTS uq_sap_outbox_aggregate_event
  ON sap_outbox(aggregate_type, aggregate_id, event_type);

-- Key semantica para que el adapter identifique duplicados a nivel SAP.
CREATE UNIQUE INDEX IF NOT EXISTS uq_sap_outbox_idempotency
  ON sap_outbox(idempotency_key);

-- Workers consumen por estado + fecha.
CREATE INDEX IF NOT EXISTS idx_sap_outbox_state_pending
  ON sap_outbox(created_at)
  WHERE state = 'pending';
CREATE INDEX IF NOT EXISTS idx_sap_outbox_state_ambiguous
  ON sap_outbox(next_retry_at)
  WHERE state = 'ambiguous';

-- Reconciliation.
CREATE INDEX IF NOT EXISTS idx_sap_outbox_docnum
  ON sap_outbox(sap_doc_num)
  WHERE sap_doc_num IS NOT NULL;

DROP TRIGGER IF EXISTS trg_sap_outbox_updated_at ON sap_outbox;
CREATE TRIGGER trg_sap_outbox_updated_at BEFORE UPDATE ON sap_outbox
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- NOTIFY para worker (durabilidad real = polling con FOR UPDATE SKIP LOCKED,
-- NOTIFY es solo hint para reducir latencia de drain en condiciones normales).
CREATE OR REPLACE FUNCTION notify_sap_outbox_pending() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.state = 'pending' THEN
    PERFORM pg_notify(
      'sap_outbox_channel',
      json_build_object(
        'op', TG_OP,
        'id', NEW.id,
        'aggregate_type', NEW.aggregate_type,
        'event_type', NEW.event_type
      )::text
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sap_outbox_notify ON sap_outbox;
CREATE TRIGGER trg_sap_outbox_notify AFTER INSERT ON sap_outbox
  FOR EACH ROW EXECUTE FUNCTION notify_sap_outbox_pending();

-- ============================================================
-- Tabla ref_healing_quarantine (R18 §10.4 ref-healing).
-- No destructiva: filas con refs invalidas se MUEVEN aqui.
-- ============================================================
CREATE TABLE IF NOT EXISTS ref_healing_quarantine (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_table       TEXT NOT NULL CHECK (char_length(source_table) BETWEEN 1 AND 64),
  source_row_id      TEXT NOT NULL CHECK (char_length(source_row_id) BETWEEN 1 AND 128),
  reason_code        TEXT NOT NULL CHECK (reason_code IN (
    'ref_healing_ambiguous',
    'ref_healing_missing_sku',
    'ref_healing_renamed_sku',
    'ref_healing_orphan_pedido',
    'other'
  )),
  details            JSONB NOT NULL,
  resolved_at        TIMESTAMPTZ,
  resolved_by        TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ref_healing_quarantine_source
  ON ref_healing_quarantine(source_table, source_row_id);
CREATE INDEX IF NOT EXISTS idx_ref_healing_quarantine_unresolved
  ON ref_healing_quarantine(created_at)
  WHERE resolved_at IS NULL;

DROP TRIGGER IF EXISTS trg_ref_healing_quarantine_updated_at ON ref_healing_quarantine;
CREATE TRIGGER trg_ref_healing_quarantine_updated_at BEFORE UPDATE ON ref_healing_quarantine
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
