-- ============================================================
-- 041_asig_invariant_log.sql
-- R24 P11.E (D5) — tabla de log de invariantes ASIG para health-check worker.
--
-- Contexto:
--   El legacy `functions/core/asig-invariant.js` sólo cubría el invariante
--   "zombie ASIG" (state='asig' con qty_open<=0) usado inline por
--   reparto-core. En moderno el enfoque es inverso: el schema PG ya refuerza
--   invariantes criticos via constraints (ver 010_pedido_lineas_r14.sql y
--   011_stock_asignado.sql), y los invariantes de referencia + consistencia
--   derivada se detectan con un health-check worker scheduled que loguea
--   hallazgos en esta tabla.
--
-- Invariantes ya reforzados en schema (NO requieren worker):
--   - qty_asignada > 0              (011_stock_asignado.sql)
--   - qty_entregada >= 0            (011_stock_asignado.sql)
--   - qty_entregada <= qty_asignada (chk_stock_asignado_qty_balance)
--   - unique (pedido_linea_id) WHERE released_at IS NULL
--                                   (uq_stock_asignado_linea_active)
--   - pedido_id/pedido_linea_id FKs (011_stock_asignado.sql)
--
-- Invariantes delegados al worker (reporte, no bloqueo):
--   - sku_not_found       : ASIG.sku no existe en productos
--   - client_not_found    : pedido asociado apunta a cliente inexistente
--   - orphan_pedido       : ASIG apunta a pedido inexistente (deberia ser
--                           imposible por FK, pero el worker lo verifica
--                           como defensa en profundidad)
--   - cancelled_pedido    : ASIG activa con pedido cancelled
--   - invoiced_pedido     : ASIG activa pero linea de pedido 'invoiced'
--   - zombie_asig         : ASIG activa pero qty_open de la linea <= 0
--                           (equivalente moderno a findZombieAsigLines legacy)
--   - qty_mismatch        : qty_asignada > cantidad de la linea
--   - deposito_inconsistent : deposito de ASIG distinto al de linea (post-D11)
--
-- Reglas de uso:
--   - Idempotencia: UNIQUE partial sobre (asig_id, rule_id) WHERE resolved_at IS NULL.
--     El worker inserta con ON CONFLICT DO NOTHING; si el mismo invariante
--     sobre la misma ASIG ya fue reportado y sigue abierto, no duplica.
--   - No elimina datos reales. Sólo reporta.
--   - resolved_at lo setea un operador humano (via UI o script manual) cuando
--     el caso fue remediado; el worker no lo setea automáticamente.
--
-- Reverse (NO ejecutable en PROD):
--   DROP TABLE asig_invariant_log;
-- ============================================================

CREATE TABLE IF NOT EXISTS asig_invariant_log (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  detected_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  rule_id       TEXT NOT NULL CHECK (char_length(rule_id) BETWEEN 1 AND 64),
  asig_id       UUID REFERENCES stock_asignado(id) ON DELETE CASCADE,
  details       JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolved_at   TIMESTAMPTZ NULL,
  resolved_by   TEXT NULL,
  resolved_note TEXT NULL
);

-- Idempotencia del worker: un mismo (asig_id, rule_id) abierto sólo una vez.
-- Nota: cuando resolved_at NO es NULL el registro queda historico y no bloquea
-- nuevos reportes futuros si el invariante reaparece.
CREATE UNIQUE INDEX IF NOT EXISTS uq_asig_invariant_log_open
  ON asig_invariant_log(asig_id, rule_id)
  WHERE resolved_at IS NULL;

-- Queries comunes del dashboard / alertas.
CREATE INDEX IF NOT EXISTS idx_asig_invariant_log_rule_open
  ON asig_invariant_log(rule_id, detected_at DESC)
  WHERE resolved_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_asig_invariant_log_detected_at
  ON asig_invariant_log(detected_at DESC);

COMMENT ON TABLE asig_invariant_log IS
  'R24 P11.E: log de invariantes ASIG detectados por health-check worker. Reporte, no enforcement. Ver modern/apps/api/src/workers/asig-invariant-worker.ts.';
COMMENT ON COLUMN asig_invariant_log.rule_id IS
  'Identificador del invariante violado. Ver R24_31_P11E_ASIG_INVARIANT.md §2.';
COMMENT ON COLUMN asig_invariant_log.resolved_at IS
  'Set manual por operador cuando remedia el caso; el worker no lo setea nunca.';
