-- ============================================================
-- 027_buyer_uq.sql
-- R17 Frente A — UNIQUE adicional en client_buyer_stats_top_sku.
--
-- Contexto: en 015_buyer.sql PRIMARY KEY (card_code, window_months, rank_pos).
-- Esa PK NO previene duplicar el mismo SKU dentro de la misma ventana
-- (ej. rank_pos=1 sku=ABC y rank_pos=5 sku=ABC). El publisher v3 espera
-- sin duplicados pero el DB no lo enforza.
--
-- R17 §4 PR-027: agregar UNIQUE(card_code, window_months, sku) sin alterar
-- rankings existentes. Si hay duplicados actuales el ALTER falla → se
-- ejecuta un cleanup previo que conserva la fila con rank_pos más bajo.
--
-- Idempotente.
-- ============================================================

-- ------------------------------------------------------------
-- Cleanup defensivo: si existen duplicados (card_code, window_months,
-- sku), conservar la fila con rank_pos más bajo (mejor ranked).
-- ------------------------------------------------------------
WITH dups AS (
  SELECT
    ctid,
    ROW_NUMBER() OVER (
      PARTITION BY card_code, window_months, sku
      ORDER BY rank_pos ASC, ctid
    ) AS rn
  FROM client_buyer_stats_top_sku
)
DELETE FROM client_buyer_stats_top_sku t
USING dups d
WHERE t.ctid = d.ctid AND d.rn > 1;

-- ------------------------------------------------------------
-- UNIQUE adicional. NO altera la PK existente (rankings intactos).
-- ------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_buyer_top_sku_card_window_sku
  ON client_buyer_stats_top_sku(card_code, window_months, sku);

COMMENT ON INDEX uq_buyer_top_sku_card_window_sku IS
  'R17 §4 PR-027 — Previene duplicar un mismo SKU en la misma ventana. No afecta rankings.';
