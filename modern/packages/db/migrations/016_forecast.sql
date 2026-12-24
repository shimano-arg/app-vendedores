-- ============================================================
-- 016_forecast.sql
-- R15 §9 Bloque C (1-3) — Modulo Forecast.
--
-- Equivalente conceptual a Firestore forecast_output/{slug} +
-- forecast_output_meta/current (ver firestore.rules 874-888,
-- escrito por scripts/forecast/v3/publish_iter_2.py). En legacy
-- la unidad es la subfamilia; en modern mantenemos esa
-- granularidad para no inventar reglas comerciales nuevas.
--
-- La generacion de forecast sigue viviendo en el pipeline Python
-- aislado: estas tablas SOLO almacenan output. El router expone
-- lectura + upload (replace) en modo admin.
--
-- Idempotente (IF NOT EXISTS).
-- ============================================================

-- ------------------------------------------------------------
-- forecast_run
-- Metadata global de una corrida (meta/current en legacy). Varias
-- corridas pueden coexistir historicamente; el flag "is_current"
-- indica cual es la vigente.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS forecast_run (
  version_id       TEXT PRIMARY KEY CHECK (char_length(version_id) BETWEEN 1 AND 128),
  approach         TEXT NOT NULL CHECK (char_length(approach) BETWEEN 1 AND 128),
  generated_at     TIMESTAMPTZ NOT NULL,
  is_current       BOOLEAN NOT NULL DEFAULT FALSE,
  wape_median      NUMERIC(6,3),
  n_subfamilias    INTEGER NOT NULL DEFAULT 0 CHECK (n_subfamilias >= 0),
  n_wape_lt_03     INTEGER NOT NULL DEFAULT 0 CHECK (n_wape_lt_03 >= 0),
  n_wape_lt_05     INTEGER NOT NULL DEFAULT 0 CHECK (n_wape_lt_05 >= 0),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Solo una corrida vigente a la vez. Partial unique index con constante
-- (TRUE) asegura la invariante sin bloquear multiples filas con
-- is_current=false. Postgres exige expresion unica por fila con WHERE.
CREATE UNIQUE INDEX IF NOT EXISTS uq_forecast_run_current
  ON forecast_run((TRUE)) WHERE is_current;

DROP TRIGGER IF EXISTS trg_forecast_run_updated_at ON forecast_run;
CREATE TRIGGER trg_forecast_run_updated_at BEFORE UPDATE ON forecast_run
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- forecast_subfamilia_output
-- Resumen por subfamilia dentro de una corrida (forecast_output/{slug}).
-- metrics y config quedan como columnas tipadas para habilitar filtros
-- basicos (orden por wape ascendente es la UX principal).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS forecast_subfamilia_output (
  version_id         TEXT NOT NULL REFERENCES forecast_run(version_id) ON DELETE CASCADE,
  subfamilia_slug    TEXT NOT NULL CHECK (subfamilia_slug ~ '^[a-z0-9][a-z0-9-]{0,127}$'),
  subfamilia         TEXT NOT NULL,
  wape               NUMERIC(6,3) CHECK (wape IS NULL OR wape >= 0),
  bias               NUMERIC(10,3),
  mae                NUMERIC(14,2),
  n_obs              INTEGER NOT NULL DEFAULT 0 CHECK (n_obs >= 0),
  horizon            INTEGER NOT NULL CHECK (horizon BETWEEN 1 AND 24),
  backtest_h         INTEGER CHECK (backtest_h IS NULL OR backtest_h BETWEEN 1 AND 24),
  backtest_windows   INTEGER CHECK (backtest_windows IS NULL OR backtest_windows BETWEEN 1 AND 24),
  approach           TEXT NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (version_id, subfamilia_slug)
);

CREATE INDEX IF NOT EXISTS idx_forecast_subfamilia_wape
  ON forecast_subfamilia_output(version_id, wape ASC NULLS LAST);

CREATE INDEX IF NOT EXISTS idx_forecast_subfamilia_slug
  ON forecast_subfamilia_output(subfamilia_slug);

DROP TRIGGER IF EXISTS trg_forecast_subfamilia_updated_at ON forecast_subfamilia_output;
CREATE TRIGGER trg_forecast_subfamilia_updated_at BEFORE UPDATE ON forecast_subfamilia_output
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- forecast_point
-- Puntos del forecast (array forecast[] en legacy). Un punto por
-- (version, subfamilia, ds). h es el indice relativo (1..horizon)
-- para facilitar queries "primeros H meses".
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS forecast_point (
  version_id         TEXT NOT NULL,
  subfamilia_slug    TEXT NOT NULL,
  ds                 DATE NOT NULL,
  h                  INTEGER NOT NULL CHECK (h BETWEEN 1 AND 24),
  y_hat              INTEGER NOT NULL CHECK (y_hat >= 0),
  pi_lo              INTEGER CHECK (pi_lo IS NULL OR pi_lo >= 0),
  pi_hi              INTEGER CHECK (pi_hi IS NULL OR pi_hi >= 0),
  model              TEXT NOT NULL,
  alpha              NUMERIC(6,4) CHECK (alpha IS NULL OR (alpha >= 0 AND alpha <= 1)),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (version_id, subfamilia_slug, ds),
  FOREIGN KEY (version_id, subfamilia_slug)
    REFERENCES forecast_subfamilia_output(version_id, subfamilia_slug) ON DELETE CASCADE,
  CONSTRAINT forecast_point_pi_order CHECK (
    pi_lo IS NULL OR pi_hi IS NULL OR pi_lo <= pi_hi
  )
);

CREATE INDEX IF NOT EXISTS idx_forecast_point_slug_ds
  ON forecast_point(subfamilia_slug, ds);

CREATE INDEX IF NOT EXISTS idx_forecast_point_version_h
  ON forecast_point(version_id, h);

-- ------------------------------------------------------------
-- forecast_config
-- Catalogo de configuracion (multipliers + discontinued SKUs) por
-- bucket. Modelo simple key/value para preservar la forma legacy
-- forecast_config/{docId}.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS forecast_config (
  bucket        TEXT NOT NULL CHECK (bucket IN ('multipliers', 'discontinued_skus')),
  key           TEXT NOT NULL CHECK (char_length(key) BETWEEN 1 AND 128),
  value_numeric NUMERIC(10,4),
  value_boolean BOOLEAN,
  value_text    TEXT,
  updated_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (bucket, key),
  CONSTRAINT forecast_config_payload_present CHECK (
    value_numeric IS NOT NULL OR value_boolean IS NOT NULL OR value_text IS NOT NULL
  )
);

DROP TRIGGER IF EXISTS trg_forecast_config_updated_at ON forecast_config;
CREATE TRIGGER trg_forecast_config_updated_at BEFORE UPDATE ON forecast_config
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
