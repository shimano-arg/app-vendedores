-- ============================================================
-- 022_catalogo_jerarquia.sql
-- R17 Frente A — Jerarquía catálogo (familias + subfamilias).
--
-- Decisiones R17 §4 preservadas:
--   - productos.familia / productos.subfamilia TEXT libres SE PRESERVAN
--     (auditoría y datos legacy sin match).
--   - Las columnas FK nuevas (familia_codigo, subfamilia_slug) quedan
--     NULL hasta que un backfill revisado las complete.
--   - Seed inicial a partir de códigos ya presentes en:
--       * productos.familia (TEXT libre)
--       * forecast_subfamilia_output.subfamilia_slug
--     SIN inferir marca para familias desconocidas: 'OTROS'. Ese flag
--     permite auditar y recategorizar manualmente.
--
-- Idempotente.
-- ============================================================

-- ------------------------------------------------------------
-- familias
--
-- marca: enum alineado con productos.marca (SHIMANO/PESCA/BIKE/OTROS).
-- La categoría comercial Pesca/Bike es crítica para reportes:
-- ver project_rentabilidad_pesca_sar_fase2 (feedback no_ncm, no_free_inventory).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS familias (
  codigo      TEXT PRIMARY KEY CHECK (char_length(codigo) BETWEEN 1 AND 64),
  nombre      TEXT NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 128),
  marca       TEXT NOT NULL CHECK (marca IN ('SHIMANO','PESCA','BIKE','OTROS')),
  descripcion TEXT CHECK (descripcion IS NULL OR char_length(descripcion) BETWEEN 1 AND 500),
  activo      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_familias_marca ON familias(marca) WHERE activo;

DROP TRIGGER IF EXISTS trg_familias_updated_at ON familias;
CREATE TRIGGER trg_familias_updated_at BEFORE UPDATE ON familias
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- subfamilias
--
-- slug: formato forecast_subfamilia_output.subfamilia_slug (string
-- normalizado, kebab/lower). FK a familias para derivar marca.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS subfamilias (
  slug           TEXT PRIMARY KEY CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{0,127}$'),
  nombre         TEXT NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 128),
  familia_codigo TEXT NOT NULL REFERENCES familias(codigo) ON DELETE RESTRICT,
  activo         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_subfamilias_familia
  ON subfamilias(familia_codigo) WHERE activo;

DROP TRIGGER IF EXISTS trg_subfamilias_updated_at ON subfamilias;
CREATE TRIGGER trg_subfamilias_updated_at BEFORE UPDATE ON subfamilias
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- productos: agregar columnas FK, preservando TEXT libres.
-- ------------------------------------------------------------
ALTER TABLE productos
  ADD COLUMN IF NOT EXISTS familia_codigo   TEXT
    REFERENCES familias(codigo) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS subfamilia_slug  TEXT
    REFERENCES subfamilias(slug) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_productos_familia_codigo
  ON productos(familia_codigo) WHERE familia_codigo IS NOT NULL AND activo;
CREATE INDEX IF NOT EXISTS idx_productos_subfamilia_slug
  ON productos(subfamilia_slug) WHERE subfamilia_slug IS NOT NULL AND activo;

-- ------------------------------------------------------------
-- Invariante catálogo: si producto.subfamilia_slug está seteado,
-- subfamilia.familia_codigo debe coincidir con producto.familia_codigo
-- (cuando ambos estén presentes).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION assert_catalogo_coherence() RETURNS TRIGGER AS $$
DECLARE
  sub_fam TEXT;
BEGIN
  IF NEW.subfamilia_slug IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT familia_codigo INTO sub_fam FROM subfamilias WHERE slug = NEW.subfamilia_slug;
  IF sub_fam IS NULL THEN
    RAISE EXCEPTION 'subfamilia_slug=% no existe', NEW.subfamilia_slug
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.familia_codigo IS NOT NULL AND NEW.familia_codigo <> sub_fam THEN
    RAISE EXCEPTION 'familia_codigo=% no coincide con subfamilias.familia_codigo=% (slug=%)',
      NEW.familia_codigo, sub_fam, NEW.subfamilia_slug
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.familia_codigo IS NULL THEN
    NEW.familia_codigo := sub_fam;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_productos_catalogo_coherence ON productos;
CREATE TRIGGER trg_productos_catalogo_coherence
  BEFORE INSERT OR UPDATE OF familia_codigo, subfamilia_slug ON productos
  FOR EACH ROW EXECUTE FUNCTION assert_catalogo_coherence();

-- ------------------------------------------------------------
-- Seed familias — derivado de productos.familia (TEXT libre).
-- Marca inicial 'OTROS' (sin inferir). La reclasificación a
-- SHIMANO/PESCA/BIKE queda a cargo del publisher comercial.
-- ------------------------------------------------------------
INSERT INTO familias (codigo, nombre, marca)
SELECT
  familia              AS codigo,
  familia              AS nombre,
  'OTROS'::TEXT        AS marca
FROM productos
WHERE familia IS NOT NULL
  AND char_length(familia) BETWEEN 1 AND 64
GROUP BY familia
ON CONFLICT (codigo) DO NOTHING;

-- ------------------------------------------------------------
-- Seed subfamilias — derivado de forecast_subfamilia_output.subfamilia_slug.
-- familia_codigo por default: 'OTROS' si no existe; si existe en
-- productos.familia se podría refinar, pero R17 §4 nos pide NO fuzzy
-- automático — queda 'OTROS' (sentinela recategorizable).
-- ------------------------------------------------------------
INSERT INTO familias (codigo, nombre, marca)
VALUES ('OTROS', 'Sin clasificar (recategorizar)', 'OTROS')
ON CONFLICT (codigo) DO NOTHING;

INSERT INTO subfamilias (slug, nombre, familia_codigo)
SELECT
  subfamilia_slug      AS slug,
  COALESCE(subfamilia, subfamilia_slug) AS nombre,
  'OTROS'::TEXT        AS familia_codigo
FROM forecast_subfamilia_output
WHERE subfamilia_slug ~ '^[a-z0-9][a-z0-9_-]{0,127}$'
GROUP BY subfamilia_slug, subfamilia
ON CONFLICT (slug) DO NOTHING;

COMMENT ON TABLE familias IS
  'R17 §4 — Jerarquía catálogo. Marca enum SHIMANO/PESCA/BIKE/OTROS. Backfill desde productos.familia con marca=OTROS pendiente de reclasificación.';
COMMENT ON TABLE subfamilias IS
  'R17 §4 — subfamilia_slug alineado con forecast_subfamilia_output.subfamilia_slug.';
