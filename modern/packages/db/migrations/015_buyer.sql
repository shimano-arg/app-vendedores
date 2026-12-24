-- ============================================================
-- 015_buyer.sql
-- R15 §9 Bloque C (1-3) — Modulo Buyer.
--
-- Equivalente conceptual a Firestore client_buyer_stats/{cardCode}
-- (ver firestore.rules match /client_buyer_stats/{cardCode},
-- linea 1644; writer: functions/core/buyer-stats-core.js +
-- functions/index.js lineas 4259-4480). Agregaciones por ventana
-- (3/6/12/24 meses) sobre v_ventas_lineas (BigQuery). En modern
-- normalizamos:
--
--   * client_buyer_stats: 1 fila por cardCode, con enriquecimiento
--     geo (provincia / localidad / direccion). Sin arrays grandes.
--   * client_buyer_stats_window: 1 fila por (cardCode, ventana).
--     Columnas numericas simples + metadatos.
--   * client_buyer_stats_top_sku: top-N SKUs por ventana. Limite
--     200 observado en legacy (v1351) por SKU/ventana.
--   * client_buyer_stats_top_categoria: todas las categorias.
--
-- Idempotente (IF NOT EXISTS). Writes solo desde el CF server-side
-- (admin SDK). En modern simulamos ese gate exigiendo rol=admin
-- en los routes. Las reglas comerciales (NC no es compra, fechas
-- solo de INVOICE, etc) son del publisher y se preservan ahi.
-- ============================================================

-- ------------------------------------------------------------
-- client_buyer_stats (header, 1 fila por cardCode)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS client_buyer_stats (
  card_code     TEXT PRIMARY KEY CHECK (char_length(card_code) BETWEEN 1 AND 64),
  card_name     TEXT,
  provincia     TEXT,
  localidad     TEXT,
  direccion     TEXT,
  last_run_at   TIMESTAMPTZ,       -- cuando se corrio el publisher batch
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_client_buyer_stats_provincia
  ON client_buyer_stats(provincia) WHERE provincia IS NOT NULL;

DROP TRIGGER IF EXISTS trg_client_buyer_stats_updated_at ON client_buyer_stats;
CREATE TRIGGER trg_client_buyer_stats_updated_at BEFORE UPDATE ON client_buyer_stats
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- client_buyer_stats_window
-- Ventanas enteras positivas (3, 6, 12, 24). Replican stats_{N}m.
-- Las fechas salen SOLO de INVOICE (regla v1542 preservada por el
-- publisher aguas arriba). Aca solo guardamos el resultado.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS client_buyer_stats_window (
  card_code             TEXT NOT NULL REFERENCES client_buyer_stats(card_code) ON DELETE CASCADE,
  window_months         INTEGER NOT NULL CHECK (window_months IN (3, 6, 12, 24)),
  monto_total           NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (monto_total >= 0),
  monto_bruto           NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (monto_bruto >= 0),
  notas_credito_ars     NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (notas_credito_ars <= 0),
  notas_credito_count   INTEGER NOT NULL DEFAULT 0 CHECK (notas_credito_count >= 0),
  facturas_count        INTEGER NOT NULL DEFAULT 0 CHECK (facturas_count >= 0),
  monto_promedio        NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (monto_promedio >= 0),
  primera_compra        DATE,
  ultima_compra         DATE,
  frecuencia_dias       NUMERIC(8,2),
  facturas_por_mes      NUMERIC(8,2) NOT NULL DEFAULT 0 CHECK (facturas_por_mes >= 0),
  dias_desde_ultima     INTEGER,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (card_code, window_months),
  CONSTRAINT buyer_window_fechas_coherentes CHECK (
    (primera_compra IS NULL AND ultima_compra IS NULL)
    OR (primera_compra IS NOT NULL AND ultima_compra IS NOT NULL AND primera_compra <= ultima_compra)
  )
);

CREATE INDEX IF NOT EXISTS idx_buyer_window_monto
  ON client_buyer_stats_window(window_months, monto_total DESC);

DROP TRIGGER IF EXISTS trg_buyer_window_updated_at ON client_buyer_stats_window;
CREATE TRIGGER trg_buyer_window_updated_at BEFORE UPDATE ON client_buyer_stats_window
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- client_buyer_stats_top_sku
-- Top 200 SKUs por ventana (legacy limit v1351, Firestore doc 11MB).
-- categoria es string libre: la deriva el publisher v3.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS client_buyer_stats_top_sku (
  card_code       TEXT NOT NULL,
  window_months   INTEGER NOT NULL CHECK (window_months IN (3, 6, 12, 24)),
  rank_pos        INTEGER NOT NULL CHECK (rank_pos BETWEEN 1 AND 500),
  sku             TEXT NOT NULL CHECK (char_length(sku) BETWEEN 1 AND 64),
  nombre          TEXT NOT NULL,
  qty             NUMERIC(14,2) NOT NULL DEFAULT 0,
  monto           NUMERIC(14,2) NOT NULL DEFAULT 0,
  pct_monto       NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (pct_monto >= 0 AND pct_monto <= 100),
  categoria       TEXT NOT NULL DEFAULT 'OTRO',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (card_code, window_months, rank_pos),
  FOREIGN KEY (card_code, window_months)
    REFERENCES client_buyer_stats_window(card_code, window_months) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_buyer_top_sku_lookup
  ON client_buyer_stats_top_sku(card_code, window_months, rank_pos);

-- ------------------------------------------------------------
-- client_buyer_stats_top_categoria
-- Todas las categorias con share %. Rank_pos por ventana.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS client_buyer_stats_top_categoria (
  card_code       TEXT NOT NULL,
  window_months   INTEGER NOT NULL CHECK (window_months IN (3, 6, 12, 24)),
  rank_pos        INTEGER NOT NULL CHECK (rank_pos BETWEEN 1 AND 100),
  categoria       TEXT NOT NULL,
  monto           NUMERIC(14,2) NOT NULL DEFAULT 0,
  pct_monto       NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (pct_monto >= 0 AND pct_monto <= 100),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (card_code, window_months, rank_pos),
  FOREIGN KEY (card_code, window_months)
    REFERENCES client_buyer_stats_window(card_code, window_months) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_buyer_top_categoria_lookup
  ON client_buyer_stats_top_categoria(card_code, window_months, rank_pos);
