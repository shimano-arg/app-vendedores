-- ============================================================
-- 034_pedido_lineas_fifo.sql
-- R19 Frente B — FIFO BO→ASIG persistido.
--
-- Contexto:
--   En R18 Frente C bo-asig-fifo-worker era orden-ordenado-por-created_at
--   sin indice dedicado, y sin ningun marcador persistente del orden FIFO.
--   Si llegaba stock nuevo y 10 BOs competian, la query ordenaba por
--   created_at ASC pero no habia garantia de que un re-run devolviera
--   el mismo orden (ties en created_at con mismo timestamp).
--
--   `fifo_index` es un contador monotonico secuencial POR SKU sobre las
--   lineas en estado 'backorder'. Se setea al crear la linea o al entrar
--   a estado 'backorder' y queda fijo (orden absoluto FIFO).
--
-- Invariantes:
--   - fifo_index es NULL para lineas que NUNCA estuvieron en backorder.
--   - Al pasar a backorder por primera vez: fifo_index = max(fifo_index
--     para ese SKU en estado backorder activo) + 1. Si no hay BO activo,
--     arranca en 1.
--   - Al salir de backorder (ASIG/confirmed/invoiced/cancelled/recycled),
--     fifo_index queda fijo como historial.
--   - Un sweep de reseteo manual podria compactar los indices, pero NO es
--     necesario para correctness.
-- ============================================================

ALTER TABLE pedido_lineas
  ADD COLUMN IF NOT EXISTS fifo_index BIGINT;

-- Indice parcial: solo lineas activas en backorder. Reads de FIFO
-- promotion filtran por estado='backorder' primero.
CREATE INDEX IF NOT EXISTS idx_pedido_lineas_sku_fifo_active
  ON pedido_lineas(sku, fifo_index)
  WHERE estado = 'backorder' AND fifo_index IS NOT NULL;

-- Indice de lookup FIFO general (todos los estados, para historial).
CREATE INDEX IF NOT EXISTS idx_pedido_lineas_sku_fifo
  ON pedido_lineas(sku, fifo_index)
  WHERE fifo_index IS NOT NULL;

-- CHECK: fifo_index positivo cuando presente.
ALTER TABLE pedido_lineas
  DROP CONSTRAINT IF EXISTS pedido_lineas_fifo_positive;
ALTER TABLE pedido_lineas
  ADD CONSTRAINT pedido_lineas_fifo_positive
  CHECK (fifo_index IS NULL OR fifo_index > 0);

COMMENT ON COLUMN pedido_lineas.fifo_index IS
  'R19 Frente B — Orden FIFO absoluto por SKU para promocion BO→ASIG. Se asigna al entrar a estado backorder, queda fijo. NULL = nunca fue BO.';
