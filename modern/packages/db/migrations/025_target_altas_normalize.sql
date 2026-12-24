-- ============================================================
-- 025_target_altas_normalize.sql
-- R17 Frente A — Normalizar target_altas (TEXT[] → tabla hija).
--
-- Decisiones R17 §4 preservadas:
--   - target_altas.alta_ids TEXT[] se preserva (auditoría + rollback).
--   - target_altas_items es la forma canónica nueva (PK compuesta).
--   - VIEW target_altas_legacy expone el shape viejo para compatibilidad
--     con el código que todavía espera el array.
--   - FK a clientes(id) — recordatorio R17 §4: clientes.card_code NO es
--     PK (UNIQUE índice parcial). La PK natural es clientes.id TEXT.
--
-- Idempotente.
-- ============================================================

CREATE TABLE IF NOT EXISTS target_altas_items (
  vendedor_id   TEXT NOT NULL REFERENCES vendedores(id) ON DELETE RESTRICT,
  year          INTEGER NOT NULL CHECK (year BETWEEN 2020 AND 2100),
  month         INTEGER NOT NULL CHECK (month BETWEEN 0 AND 11),
  cliente_id    TEXT NOT NULL REFERENCES clientes(id)   ON DELETE RESTRICT,
  added_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  added_by      TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (vendedor_id, year, month, cliente_id)
);

CREATE INDEX IF NOT EXISTS idx_target_altas_items_vendedor
  ON target_altas_items(vendedor_id, year, month);
CREATE INDEX IF NOT EXISTS idx_target_altas_items_cliente
  ON target_altas_items(cliente_id);

-- ------------------------------------------------------------
-- Migración de datos: target_altas.alta_ids TEXT[] → filas.
--
-- Precaución: en la arquitectura actual alta_ids pueden ser ids que NO
-- son clientes.id (son card_code / firestore docIds legacy). Para
-- preservar invariantes de FK, solo migramos las entradas que hacen
-- match EXACTO con clientes.id. El resto queda en target_altas.alta_ids
-- para auditar manualmente (R17 §4: no fuzzy, no inferencia).
--
-- INSERT ... ON CONFLICT DO NOTHING garantiza idempotencia.
-- ------------------------------------------------------------
INSERT INTO target_altas_items (vendedor_id, year, month, cliente_id, added_by)
SELECT
  ta.vendedor_id,
  ta.year,
  ta.month,
  unnested.alta_id AS cliente_id,
  ta.updated_by
FROM target_altas ta
CROSS JOIN LATERAL unnest(ta.alta_ids) AS unnested(alta_id)
WHERE unnested.alta_id IS NOT NULL
  AND unnested.alta_id IN (SELECT id FROM clientes)
ON CONFLICT (vendedor_id, year, month, cliente_id) DO NOTHING;

-- ------------------------------------------------------------
-- VIEW de compatibilidad: devuelve shape idéntico al legacy
-- target_altas (vendedor_id, year, month, alta_ids[]).
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW target_altas_legacy AS
SELECT
  vendedor_id,
  year,
  month,
  COALESCE(
    ARRAY_AGG(cliente_id ORDER BY added_at) FILTER (WHERE cliente_id IS NOT NULL),
    ARRAY[]::TEXT[]
  ) AS alta_ids,
  MAX(added_by) AS updated_by,
  MIN(created_at) AS created_at,
  MAX(added_at) AS updated_at
FROM target_altas_items
GROUP BY vendedor_id, year, month;

COMMENT ON TABLE target_altas_items IS
  'R17 §4 — Forma normalizada de VDI target_altas. PK compuesta (vendedor_id,year,month,cliente_id). target_altas.alta_ids TEXT[] se preserva por auditoría; solo migran entradas con match exacto contra clientes.id.';
COMMENT ON VIEW target_altas_legacy IS
  'R17 §4 — Compatibilidad shape legacy {vendedor_id, year, month, alta_ids[]}. Los call-sites que escribían a target_altas deben migrar a target_altas_items vía función aplicativa.';
