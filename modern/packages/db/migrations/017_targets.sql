-- ============================================================
-- 017_targets.sql
-- R15 §9 Bloque C (1-3) — Modulo Targets.
--
-- Equivalente conceptual a Firestore targets/{docId} (ver
-- firestore.rules 817-821 + src/domains/targets.js). docId legacy
-- es "{normKey(vendorKey)}_{YYYY}_{MM0-11padStart}"; en modern
-- usamos (vendedor_id, year, month) como PK natural y guardamos
-- legacy_doc_id para poder cruzar con Firestore durante paridad.
--
-- target_altas replica Firestore vdi_target_altas/{vendor_YYYYMM}
-- para VDI (Santiago / Ioannis).
--
-- Idempotente (IF NOT EXISTS).
-- ============================================================

-- ------------------------------------------------------------
-- targets
-- 1 fila por (vendedor, year, month). target_ars es la suma de
-- familias (regla v1335 preservada en el publisher UI).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS targets (
  vendedor_id        TEXT NOT NULL REFERENCES vendedores(id) ON DELETE RESTRICT,
  year               INTEGER NOT NULL CHECK (year BETWEEN 2020 AND 2100),
  month              INTEGER NOT NULL CHECK (month BETWEEN 0 AND 11),
  target_ars         NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (target_ars >= 0),
  target_reel        NUMERIC(14,2) CHECK (target_reel IS NULL OR target_reel >= 0),
  target_canas       NUMERIC(14,2) CHECK (target_canas IS NULL OR target_canas >= 0),
  target_lineas      NUMERIC(14,2) CHECK (target_lineas IS NULL OR target_lineas >= 0),
  target_visitas     INTEGER CHECK (target_visitas IS NULL OR target_visitas >= 0),
  updated_by         TEXT,       -- uid sinth. del user que guardo
  updated_by_email   TEXT,
  legacy_doc_id      TEXT,       -- "<normKey>_YYYY_MM" para cruzar vs Firestore
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (vendedor_id, year, month),
  CONSTRAINT targets_email_format CHECK (
    updated_by_email IS NULL OR updated_by_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
  )
);

CREATE INDEX IF NOT EXISTS idx_targets_year_month
  ON targets(year, month);

CREATE UNIQUE INDEX IF NOT EXISTS uq_targets_legacy_doc_id
  ON targets(legacy_doc_id) WHERE legacy_doc_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_targets_updated_at ON targets;
CREATE TRIGGER trg_targets_updated_at BEFORE UPDATE ON targets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- target_altas (VDI)
-- 1 fila por (vendedor, year, month). alta_ids es la lista de
-- clientes dados de alta en SAP ese mes (array de ids externos).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS target_altas (
  vendedor_id   TEXT NOT NULL REFERENCES vendedores(id) ON DELETE RESTRICT,
  year          INTEGER NOT NULL CHECK (year BETWEEN 2020 AND 2100),
  month         INTEGER NOT NULL CHECK (month BETWEEN 0 AND 11),
  alta_ids      TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  updated_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (vendedor_id, year, month)
);

-- Postgres no admite subqueries en CHECK constraints: la invariante de
-- "sin duplicados en alta_ids" se enforza via trigger BEFORE INSERT/UPDATE.
-- La validacion a nivel API (Zod + TargetAltasSchema) es la primera linea
-- de defensa; el trigger es defense-in-depth por si alguien escribe directo.
CREATE OR REPLACE FUNCTION target_altas_assert_no_duplicates() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.alta_ids IS NOT NULL AND array_length(NEW.alta_ids, 1) IS NOT NULL THEN
    IF array_length(NEW.alta_ids, 1) <> (SELECT count(DISTINCT t) FROM unnest(NEW.alta_ids) AS t) THEN
      RAISE EXCEPTION 'target_altas.alta_ids no admite duplicados (vendedor=%, year=%, month=%)',
        NEW.vendedor_id, NEW.year, NEW.month
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_target_altas_no_duplicates ON target_altas;
CREATE TRIGGER trg_target_altas_no_duplicates
  BEFORE INSERT OR UPDATE ON target_altas
  FOR EACH ROW EXECUTE FUNCTION target_altas_assert_no_duplicates();

CREATE INDEX IF NOT EXISTS idx_target_altas_year_month
  ON target_altas(year, month);

DROP TRIGGER IF EXISTS trg_target_altas_updated_at ON target_altas;
CREATE TRIGGER trg_target_altas_updated_at BEFORE UPDATE ON target_altas
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
