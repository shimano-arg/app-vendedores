-- ============================================================
-- 023_depositos.sql
-- R17 Frente A — Depósitos normalizados.
--
-- REGLA CRÍTICA PRESERVADA (project_shimano_dep12_transito_reparto):
--   - Dep 11 es el depósito físico principal.
--   - Dep 12 es tránsito: Pablo reparte 6-7 días ANTES que dep 11.
--   - getStockBreakdown ya distingue libre vs libreTransito (bug v1575→v1576).
--   - Esta migración NO cambia reglas de stock; solo normaliza el catálogo.
--
-- Decisiones R17 §4:
--   - NO remover columnas TEXT libres existentes (preservar auditoría).
--   - Las columnas FK nuevas se agregan a: pedido_lineas.deposito_codigo,
--     stock_asignado.deposito_codigo, reparto_items.deposito_codigo
--     (si aplica; reparto_items hoy lo deriva vía stock_asignado).
--   - pedido_lineas no tiene columna `deposito` en el schema actual:
--     agregamos la FK directamente (R17 §4 permite agregar columnas nuevas).
--   - stock_asignado.deposito (TEXT) ya existe y se preserva.
--
-- Idempotente.
-- ============================================================

CREATE TABLE IF NOT EXISTS depositos (
  codigo            TEXT PRIMARY KEY CHECK (char_length(codigo) BETWEEN 1 AND 16),
  nombre            TEXT NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 128),
  tipo              TEXT NOT NULL CHECK (tipo IN ('fisico','transito','virtual')),
  provincia_codigo  TEXT REFERENCES provincias(codigo) ON DELETE SET NULL,
  activo            BOOLEAN NOT NULL DEFAULT TRUE,
  descripcion       TEXT CHECK (descripcion IS NULL OR char_length(descripcion) BETWEEN 1 AND 500),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_depositos_tipo ON depositos(tipo) WHERE activo;

DROP TRIGGER IF EXISTS trg_depositos_updated_at ON depositos;
CREATE TRIGGER trg_depositos_updated_at BEFORE UPDATE ON depositos
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- Seed: depósitos core.
--  '11' PRINCIPAL físico (ver stock_asignado.deposito DEFAULT '11').
--  '12' TRANSITO (Pablo reparte 6-7d antes de dep 11).
-- ------------------------------------------------------------
INSERT INTO depositos (codigo, nombre, tipo, descripcion) VALUES
  ('11', 'Principal (físico)', 'fisico',
    'Depósito físico principal. Base para libre/reservado en stock_snapshots.'),
  ('12', 'Tránsito (Pablo)', 'transito',
    'Tránsito. Pablo reparte 6-7 días antes que dep 11. Ver getStockBreakdown.libreTransito.')
ON CONFLICT (codigo) DO NOTHING;

-- ------------------------------------------------------------
-- ALTER tablas destino: agregar deposito_codigo FK.
-- NO removemos stock_asignado.deposito (TEXT) para preservar auditoría
-- y queries legacy. El backfill mapea TEXT libre -> FK sin forzar
-- NOT NULL (feedback: pedir datos duros antes de migraciones).
-- ------------------------------------------------------------

-- pedido_lineas: nunca tuvo columna depósito; la agregamos nueva.
ALTER TABLE pedido_lineas
  ADD COLUMN IF NOT EXISTS deposito_codigo TEXT
    REFERENCES depositos(codigo) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_pedido_lineas_deposito_codigo
  ON pedido_lineas(deposito_codigo) WHERE deposito_codigo IS NOT NULL;

-- stock_asignado: ya tiene `deposito TEXT DEFAULT '11'`. Agregamos FK
-- paralela y backfill directo al valor TEXT libre (solo cuando coincide
-- con un codigo válido en `depositos`; sin fuzzy).
ALTER TABLE stock_asignado
  ADD COLUMN IF NOT EXISTS deposito_codigo TEXT
    REFERENCES depositos(codigo) ON DELETE SET NULL;

UPDATE stock_asignado sa
SET deposito_codigo = sa.deposito
WHERE deposito_codigo IS NULL
  AND sa.deposito IN (SELECT codigo FROM depositos);

CREATE INDEX IF NOT EXISTS idx_stock_asignado_deposito_codigo
  ON stock_asignado(deposito_codigo) WHERE deposito_codigo IS NOT NULL;

-- reparto_items: FK opcional por si una entrega consolida desde un
-- depósito distinto al asignado (invariante I4 verifica consistencia).
ALTER TABLE reparto_items
  ADD COLUMN IF NOT EXISTS deposito_codigo TEXT
    REFERENCES depositos(codigo) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_reparto_items_deposito_codigo
  ON reparto_items(deposito_codigo) WHERE deposito_codigo IS NOT NULL;

COMMENT ON TABLE depositos IS
  'R17 §4 — Catálogo depósitos. 11=físico principal, 12=tránsito Pablo (ver project_shimano_dep12_transito_reparto). Columnas TEXT libres preservadas.';
