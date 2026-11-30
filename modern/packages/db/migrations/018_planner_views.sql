-- ============================================================
-- 018_planner_views.sql
-- R15 Bloque C §9 — Planner (módulo 17).
--
-- Define `v_planner_pedidos`: 1 fila por pedido con la columna Kanban
-- derivada según las reglas port de `functions/core/planner-compute-column.js`
-- (v1037 2026-09-22).
--
-- Columnas Kanban (enum alineado con shared/src/planner.ts):
--   'lista_espera' | 'oferta' | 'ordenes' | 'facturar' | 'cobrado'
--
-- Prioridad top-down (port exacto de computeColumn):
--   1. ANY pedido_lineas.estado = 'invoiced' con qty_invoiced > 0 → 'facturar'
--   2. pedidos.state = 'confirmed' Y doc_num NOT NULL                 → 'ordenes'
--   3. pedidos.state = 'confirmed' SIN doc_num                        → 'oferta'
--   4. default                                                        → 'lista_espera'
--
-- Nota: la columna 'cobrado' depende de paidStatus/plannerStage que
-- todavía NO está en el schema PG R14 (viven en Firestore). Para R15 §9
-- la vista no clasifica a 'cobrado' aún; se deja el enum abierto en
-- shared/ para evolución futura (I7 — no romper el contrato).
--
-- Idempotente: CREATE OR REPLACE VIEW.
-- ============================================================

CREATE OR REPLACE VIEW v_planner_pedidos AS
WITH per_pedido AS (
  SELECT
    p.id                                          AS pedido_id,
    p.vendedor_id,
    p.cliente_id,
    p.state,
    p.doc_num,
    p.order_number,
    p.source,
    p.confirmed_at,
    p.created_at,
    p.updated_at,
    COUNT(l.id)                                   AS lines_count,
    COALESCE(SUM(l.qty_invoiced), 0)              AS total_qty_invoiced,
    COALESCE(SUM(l.qty_open), 0)                  AS total_qty_open,
    COALESCE(SUM(l.cantidad * l.precio_unitario), 0)::numeric(18,2)
                                                  AS total_bruto_ars,
    BOOL_OR(l.estado = 'invoiced' AND l.qty_invoiced > 0)
                                                  AS has_invoiced_line,
    BOOL_OR(l.estado = 'backorder')               AS has_backorder_line,
    BOOL_OR(l.estado = 'asig')                    AS has_asig_line
  FROM pedidos p
  LEFT JOIN pedido_lineas l ON l.pedido_id = p.id
  GROUP BY p.id
)
SELECT
  pp.*,
  CASE
    WHEN pp.has_invoiced_line                             THEN 'facturar'
    WHEN pp.state = 'confirmed' AND pp.doc_num IS NOT NULL THEN 'ordenes'
    WHEN pp.state = 'confirmed' AND pp.doc_num IS NULL     THEN 'oferta'
    ELSE 'lista_espera'
  END AS planner_column
FROM per_pedido pp;

COMMENT ON VIEW v_planner_pedidos IS
  'R15 §9 — Planner Kanban. 1 fila por pedido + planner_column derivada. '
  'Port de functions/core/planner-compute-column.js v1037. '
  'Cobertura: lista_espera/oferta/ordenes/facturar. "cobrado" pendiente '
  'hasta modelar paidStatus/plannerStage en PG.';
