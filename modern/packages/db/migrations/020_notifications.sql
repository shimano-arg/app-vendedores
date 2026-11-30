-- ============================================================
-- 020_notifications.sql
-- R15 §9 Bloque C — Modulo 7 Notificaciones.
-- PostgreSQL 16+. Idempotente via CREATE ... IF NOT EXISTS.
--
-- Scope:
--   - notifications: cola + historial. State machine
--       queued -> sent | failed | skipped.
--   - notification_idempotency: tabla de keys para dedupe atomico
--       via unique constraint (fallback de unique index parcial).
--
-- Reglas Firestore originales:
--   - read: target, from, admin, gerente.
--   - create: fromUid === auth.uid. hasOnly whitelist (18 campos).
--   - update: target puede tocar solo status/doneAt/readAt/read.
--   - delete: admin/gerente, o target propio.
--
-- Idempotency:
--   - (target_uid, idempotency_key) UNIQUE => re-send de misma notif
--     retorna el registro existente (created=false) sin duplicar.
--
-- Restricciones R15 Bloque C:
--   - NO envia notificaciones reales. La API crea el registro en
--     `queued`. Un worker (fuera de scope) vacia la queue.
-- ============================================================

-- ------------------------------------------------------------
-- notifications
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  idempotency_key    TEXT NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),

  type               TEXT NOT NULL CHECK (type IN (
    'waitlist_new',
    'waitlist_resolved',
    'pedido_confirmed',
    'pedido_pending_aged',
    'pedido_cancelled',
    'rendicion_approved',
    'rendicion_rejected',
    'alta_cliente_approved',
    'alta_cliente_rejected',
    'stock_asig_released',
    'task_assigned',
    'task_due_soon',
    'generic'
  )),

  channel            TEXT NOT NULL DEFAULT 'email'
                     CHECK (channel IN ('email','in_app','push')),

  target_uid         TEXT NOT NULL CHECK (char_length(target_uid) BETWEEN 1 AND 128),
  target_email       TEXT CHECK (target_email IS NULL OR char_length(target_email) BETWEEN 3 AND 256),

  from_uid           TEXT NOT NULL CHECK (char_length(from_uid) BETWEEN 1 AND 128),
  from_email         TEXT CHECK (from_email IS NULL OR char_length(from_email) BETWEEN 3 AND 256),

  title              TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 256),
  body               TEXT CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 4000),

  payload            JSONB,

  state              TEXT NOT NULL DEFAULT 'queued'
                     CHECK (state IN ('queued','sent','failed','skipped')),

  sent_at            TIMESTAMPTZ,
  read_at            TIMESTAMPTZ,
  attempts           INTEGER NOT NULL DEFAULT 0
                     CHECK (attempts >= 0 AND attempts <= 32),

  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Invariantes:
  -- state=sent    => sent_at NOT NULL + attempts >= 1
  -- state=queued  => sent_at NULL + attempts = 0
  -- state=skipped => sent_at NULL
  CONSTRAINT notifications_sent_requires_sent_at
    CHECK ((state = 'sent') = (sent_at IS NOT NULL)),
  CONSTRAINT notifications_sent_requires_attempts
    CHECK (NOT (state = 'sent' AND attempts = 0)),
  CONSTRAINT notifications_queued_zero_attempts
    CHECK (NOT (state = 'queued' AND attempts > 0)),
  CONSTRAINT notifications_skipped_no_sent_at
    CHECK (NOT (state = 'skipped' AND sent_at IS NOT NULL))
);

-- Dedupe atomico. Un (target_uid, idempotency_key) no puede repetirse.
CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_idempotency
  ON notifications(target_uid, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_notifications_target_state
  ON notifications(target_uid, state, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_state_queued
  ON notifications(created_at)
  WHERE state = 'queued';
CREATE INDEX IF NOT EXISTS idx_notifications_type_state
  ON notifications(type, state);
CREATE INDEX IF NOT EXISTS idx_notifications_from
  ON notifications(from_uid);

DROP TRIGGER IF EXISTS trg_notifications_updated_at ON notifications;
CREATE TRIGGER trg_notifications_updated_at BEFORE UPDATE ON notifications
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- NOTIFY pg_notify para worker future.
-- El worker job (fuera del scope R15 Bloque C) escucha
-- 'notifications_channel' y procesa los INSERTs con state=queued.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION notify_notification_queued() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.state = 'queued' THEN
    PERFORM pg_notify(
      'notifications_channel',
      json_build_object(
        'op', TG_OP,
        'id', NEW.id,
        'type', NEW.type,
        'channel', NEW.channel,
        'target_uid', NEW.target_uid
      )::text
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_notifications_notify ON notifications;
CREATE TRIGGER trg_notifications_notify AFTER INSERT ON notifications
  FOR EACH ROW EXECUTE FUNCTION notify_notification_queued();
