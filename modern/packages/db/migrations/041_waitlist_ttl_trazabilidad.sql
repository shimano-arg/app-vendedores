-- ============================================================
-- 041_waitlist_ttl_trazabilidad.sql
-- R24 P11.D — TTL moderno con trazabilidad (no destruir fisicamente).
--
-- Contexto reconciliado (ver R24_30_P11D_RECONCILIACION_TTL_WL.md):
--   - Legacy `functions/core/waitlist-ttl-core.js` BORRA docs waitlist
--     con source='stock-asignado-batch' + edad > 7d, y cancela las lineas
--     ASIG referenciadas en pedidosOrigenes[].
--   - Legacy `functions/core/asig-ttl-core.js` TTL 60d NO es sobre
--     waitlists: expira lineas ASIG en `pedidos` que llevan > 60d
--     en state='ASIG' sin reciclar ("basura"). No tocar aca.
--   - Moderno: preservar historial. Marcar `state='expired'` + `expired_at`
--     en vez de borrar. Vista `waitlists_active` excluye expiradas de
--     queries operativas. Si waitlist tenia `source_asig_id`, liberar
--     la ASIG (set released_at NOW + released_reason='wl_expired').
--
-- Cambios:
--   1. Agregar columnas a `waitlists`:
--      - state TEXT NOT NULL DEFAULT 'open'
--          CHECK (state IN ('open','expired','cancelled','fulfilled')).
--      - expired_at TIMESTAMPTZ NULL.
--      - source TEXT NULL (ej. 'stock-asignado-batch', 'crear-manual').
--      - expires_at TIMESTAMPTZ NULL (si NULL, el worker calcula
--        created_at + TTL segun source).
--      - source_asig_id UUID NULL REFERENCES stock_asignado(id)
--        ON DELETE SET NULL — permite liberar la ASIG al expirar la WL.
--   2. Migrar filas historicas a state='fulfilled' si materialized_at
--      IS NOT NULL, state='open' en el resto. Sin borrados.
--   3. CHECK coherencia state/timestamps.
--   4. Indices: parcial por state='open' (TTL scan rapido).
--   5. Vista `waitlists_active` que excluye expired/cancelled/fulfilled.
--   6. Unique partial index (vendedor_id, cliente_id) WHERE state='open'
--      — una WL abierta por combinacion vendedor+cliente (R15 §58, no
--      estaba implementado).
--   7. Agregar a `stock_asignado` columna `released_reason TEXT NULL`
--      para trazar la causa (ej. 'wl_expired').
--
-- Compatibilidad:
--   - Filas existentes: backfill state segun materialized_at.
--   - Campos nuevos (source, expires_at, source_asig_id) quedan NULL
--     para filas historicas, se poblan a partir de ahora al crear.
--   - Repo legacy (Firestore) no toca PG: no afecta.
--   - El worker moderno aun no corre en prod — este cambio deja el
--     schema listo.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 1. Columnas nuevas en waitlists
-- ------------------------------------------------------------
ALTER TABLE waitlists
  ADD COLUMN IF NOT EXISTS state TEXT NOT NULL DEFAULT 'open',
  ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS source TEXT NULL,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS source_asig_id UUID NULL
    REFERENCES stock_asignado(id) ON DELETE SET NULL;

-- ------------------------------------------------------------
-- 2. Backfill retrospectivo del state
--    materialized_at IS NOT NULL => 'fulfilled'
--    materialized_at IS NULL     => 'open'
-- ------------------------------------------------------------
UPDATE waitlists
  SET state = 'fulfilled'
  WHERE materialized_at IS NOT NULL
    AND state = 'open';

-- ------------------------------------------------------------
-- 3. CHECK coherencia:
--    expired => expired_at NOT NULL
--    fulfilled => materialized_at NOT NULL
--    open/cancelled => expired_at IS NULL
-- ------------------------------------------------------------
ALTER TABLE waitlists
  ADD CONSTRAINT chk_waitlists_state_values
    CHECK (state IN ('open','expired','cancelled','fulfilled'));

ALTER TABLE waitlists
  ADD CONSTRAINT chk_waitlists_expired_coherent
    CHECK (
      (state = 'expired' AND expired_at IS NOT NULL)
      OR (state <> 'expired')
    );

ALTER TABLE waitlists
  ADD CONSTRAINT chk_waitlists_fulfilled_coherent
    CHECK (
      (state = 'fulfilled' AND materialized_at IS NOT NULL)
      OR (state <> 'fulfilled')
    );

-- ------------------------------------------------------------
-- 4. Indices operativos
--    - Para scan del TTL worker: WHERE state='open' AND expires_at < now.
--    - Para listados activos por vendedor.
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_waitlists_state_expires
  ON waitlists(expires_at) WHERE state = 'open';

CREATE INDEX IF NOT EXISTS idx_waitlists_state_created
  ON waitlists(created_at) WHERE state = 'open';

-- ------------------------------------------------------------
-- 5. Vista waitlists_active (excluye expired/cancelled/fulfilled)
--    Endpoints /tx/waitlists* deben leer de esta vista o filtrar
--    por state (ambos equivalentes).
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW waitlists_active AS
  SELECT *
  FROM waitlists
  WHERE state NOT IN ('expired','cancelled','fulfilled');

-- ------------------------------------------------------------
-- 6. Unique partial index: una WL open por (vendedor_id, cliente_id).
--    R15 §58: evita WL huerfanas por cardCode duplicadas.
--    Partial: solo aplica a state='open' — permite reabrir despues
--    de un fulfilled/expired/cancelled.
-- ------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_waitlists_open_by_cliente
  ON waitlists(vendedor_id, cliente_id)
  WHERE state = 'open';

-- ------------------------------------------------------------
-- 7. Agregar razon de release a stock_asignado
-- ------------------------------------------------------------
ALTER TABLE stock_asignado
  ADD COLUMN IF NOT EXISTS released_reason TEXT NULL;

COMMIT;
