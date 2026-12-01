-- ============================================================
-- 021_geo_catalogo.sql
-- R17 Frente A — Geografía normalizada (provincias + localidades).
--
-- Decisiones R17 §4 preservadas:
--   - NO modificar columnas TEXT libres existentes (preservar auditoría).
--   - NO coincidencias fuzzy automáticas; las columnas nuevas quedan NULL.
--   - Seed inicial neutro (24 provincias AR + top-50 localidades CABA/BA/
--     Córdoba/Santa Fe). Sin inferir match contra registros existentes.
--   - Invariante: localidad.provincia_codigo debe coincidir con la
--     provincia_codigo del registro que referencia a esa localidad.
--
-- Idempotente (IF NOT EXISTS / ADD COLUMN IF NOT EXISTS / ON CONFLICT).
-- ============================================================

-- ------------------------------------------------------------
-- provincias
--
-- codigo: clave corta estable (ej. "AR-B"). No usamos INT para evitar
-- renumeraciones y para facilitar debugging en logs.
-- iso_3166_2: ISO 3166-2 (ej. "AR-B" Buenos Aires). UNIQUE opcional
-- (algunas provincias AR tienen el mismo string que `codigo`).
-- pais_iso: scope AR por ahora; preparado para AR/UY/PY cuando aplique.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS provincias (
  codigo      TEXT PRIMARY KEY CHECK (char_length(codigo) BETWEEN 2 AND 16),
  nombre      TEXT NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 128),
  iso_3166_2  TEXT CHECK (iso_3166_2 IS NULL OR iso_3166_2 ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$'),
  pais_iso    CHAR(2) NOT NULL DEFAULT 'AR' CHECK (pais_iso ~ '^[A-Z]{2}$'),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_provincias_iso_3166_2
  ON provincias(iso_3166_2) WHERE iso_3166_2 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_provincias_pais ON provincias(pais_iso);

DROP TRIGGER IF EXISTS trg_provincias_updated_at ON provincias;
CREATE TRIGGER trg_provincias_updated_at BEFORE UPDATE ON provincias
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- localidades
--
-- (provincia_codigo, nombre) es UNIQUE. id SERIAL para FKs livianas.
-- No forzamos "nombre" case-insensitive globalmente para no pelear con
-- comunas con mayúsculas/minúsculas distintas en SAP; se deja al
-- publisher normalizar antes de insertar.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS localidades (
  id                SERIAL PRIMARY KEY,
  provincia_codigo  TEXT NOT NULL REFERENCES provincias(codigo) ON DELETE RESTRICT,
  nombre            TEXT NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 128),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_localidades_prov_nombre UNIQUE (provincia_codigo, nombre)
);

CREATE INDEX IF NOT EXISTS idx_localidades_provincia
  ON localidades(provincia_codigo);

DROP TRIGGER IF EXISTS trg_localidades_updated_at ON localidades;
CREATE TRIGGER trg_localidades_updated_at BEFORE UPDATE ON localidades
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- ALTER tablas destino: agregar columnas FK nuevas, PRESERVAR las
-- TEXT libres existentes (clientes.provincia, visits.provincia,
-- visits.localidad, etc.). Backfill queda a cargo de una tarea
-- posterior con revisión humana (R17 §4: NO fuzzy automático).
-- ------------------------------------------------------------
ALTER TABLE clientes
  ADD COLUMN IF NOT EXISTS provincia_codigo TEXT
    REFERENCES provincias(codigo) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS localidad_id INTEGER
    REFERENCES localidades(id)   ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_clientes_provincia_codigo
  ON clientes(provincia_codigo) WHERE provincia_codigo IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_clientes_localidad_id
  ON clientes(localidad_id) WHERE localidad_id IS NOT NULL;

ALTER TABLE visits
  ADD COLUMN IF NOT EXISTS provincia_codigo TEXT
    REFERENCES provincias(codigo) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS localidad_id INTEGER
    REFERENCES localidades(id)   ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_visits_provincia_codigo
  ON visits(provincia_codigo) WHERE provincia_codigo IS NOT NULL;

-- repartos: destino geográfico. Ver project_shimano_dep12_transito_reparto.
ALTER TABLE repartos
  ADD COLUMN IF NOT EXISTS provincia_codigo TEXT
    REFERENCES provincias(codigo) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS localidad_id INTEGER
    REFERENCES localidades(id)   ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_repartos_provincia_codigo
  ON repartos(provincia_codigo) WHERE provincia_codigo IS NOT NULL;

-- ------------------------------------------------------------
-- Invariante geo: si una tabla referencia (provincia_codigo, localidad_id)
-- juntos, la localidad.provincia_codigo DEBE coincidir con provincia_codigo.
--
-- Postgres no admite subqueries en CHECK constraints. Implementamos la
-- invariante como función + trigger reutilizable. Se aplica a clientes,
-- visits y repartos (todas las tablas con ambas columnas).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION assert_geo_coherence() RETURNS TRIGGER AS $$
DECLARE
  loc_prov TEXT;
BEGIN
  IF NEW.localidad_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT provincia_codigo INTO loc_prov FROM localidades WHERE id = NEW.localidad_id;
  IF loc_prov IS NULL THEN
    RAISE EXCEPTION 'localidad_id=% no existe', NEW.localidad_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.provincia_codigo IS NOT NULL AND NEW.provincia_codigo <> loc_prov THEN
    RAISE EXCEPTION 'provincia_codigo=% no coincide con localidades.provincia_codigo=% (localidad_id=%)',
      NEW.provincia_codigo, loc_prov, NEW.localidad_id
      USING ERRCODE = 'check_violation';
  END IF;
  -- Si provincia_codigo es NULL pero localidad_id no, derivamos para
  -- mantener la invariante consistente sin forzar NOT NULL upstream.
  IF NEW.provincia_codigo IS NULL THEN
    NEW.provincia_codigo := loc_prov;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_clientes_geo_coherence ON clientes;
CREATE TRIGGER trg_clientes_geo_coherence
  BEFORE INSERT OR UPDATE OF provincia_codigo, localidad_id ON clientes
  FOR EACH ROW EXECUTE FUNCTION assert_geo_coherence();

DROP TRIGGER IF EXISTS trg_visits_geo_coherence ON visits;
CREATE TRIGGER trg_visits_geo_coherence
  BEFORE INSERT OR UPDATE OF provincia_codigo, localidad_id ON visits
  FOR EACH ROW EXECUTE FUNCTION assert_geo_coherence();

DROP TRIGGER IF EXISTS trg_repartos_geo_coherence ON repartos;
CREATE TRIGGER trg_repartos_geo_coherence
  BEFORE INSERT OR UPDATE OF provincia_codigo, localidad_id ON repartos
  FOR EACH ROW EXECUTE FUNCTION assert_geo_coherence();

-- ------------------------------------------------------------
-- Seed: 24 provincias AR (iso_3166_2 oficial INDEC).
-- Fuente: ISO 3166-2:AR.
-- ------------------------------------------------------------
INSERT INTO provincias (codigo, nombre, iso_3166_2, pais_iso) VALUES
  ('AR-C', 'Ciudad Autónoma de Buenos Aires', 'AR-C', 'AR'),
  ('AR-B', 'Buenos Aires',                    'AR-B', 'AR'),
  ('AR-K', 'Catamarca',                       'AR-K', 'AR'),
  ('AR-H', 'Chaco',                           'AR-H', 'AR'),
  ('AR-U', 'Chubut',                          'AR-U', 'AR'),
  ('AR-X', 'Córdoba',                         'AR-X', 'AR'),
  ('AR-W', 'Corrientes',                      'AR-W', 'AR'),
  ('AR-E', 'Entre Ríos',                      'AR-E', 'AR'),
  ('AR-P', 'Formosa',                         'AR-P', 'AR'),
  ('AR-Y', 'Jujuy',                           'AR-Y', 'AR'),
  ('AR-L', 'La Pampa',                        'AR-L', 'AR'),
  ('AR-F', 'La Rioja',                        'AR-F', 'AR'),
  ('AR-M', 'Mendoza',                         'AR-M', 'AR'),
  ('AR-N', 'Misiones',                        'AR-N', 'AR'),
  ('AR-Q', 'Neuquén',                         'AR-Q', 'AR'),
  ('AR-R', 'Río Negro',                       'AR-R', 'AR'),
  ('AR-A', 'Salta',                           'AR-A', 'AR'),
  ('AR-J', 'San Juan',                        'AR-J', 'AR'),
  ('AR-D', 'San Luis',                        'AR-D', 'AR'),
  ('AR-Z', 'Santa Cruz',                      'AR-Z', 'AR'),
  ('AR-S', 'Santa Fe',                        'AR-S', 'AR'),
  ('AR-G', 'Santiago del Estero',             'AR-G', 'AR'),
  ('AR-V', 'Tierra del Fuego',                'AR-V', 'AR'),
  ('AR-T', 'Tucumán',                         'AR-T', 'AR')
ON CONFLICT (codigo) DO NOTHING;

-- ------------------------------------------------------------
-- Seed: 50 localidades representativas en CABA / Buenos Aires /
-- Córdoba / Santa Fe. SIN match a clientes existentes (R17 §4).
-- Fuente: toponimia pública (INDEC). Se evita data personal / listas
-- reales de clientes.
-- ------------------------------------------------------------
INSERT INTO localidades (provincia_codigo, nombre) VALUES
  -- CABA (comunas y barrios top).
  ('AR-C', 'Palermo'),
  ('AR-C', 'Belgrano'),
  ('AR-C', 'Caballito'),
  ('AR-C', 'Recoleta'),
  ('AR-C', 'Villa Urquiza'),
  ('AR-C', 'Villa Crespo'),
  ('AR-C', 'Almagro'),
  ('AR-C', 'Flores'),
  ('AR-C', 'Núñez'),
  ('AR-C', 'Barracas'),
  -- Buenos Aires (GBA + grandes ciudades).
  ('AR-B', 'La Plata'),
  ('AR-B', 'Mar del Plata'),
  ('AR-B', 'Bahía Blanca'),
  ('AR-B', 'Quilmes'),
  ('AR-B', 'Lanús'),
  ('AR-B', 'Avellaneda'),
  ('AR-B', 'San Isidro'),
  ('AR-B', 'Vicente López'),
  ('AR-B', 'Tigre'),
  ('AR-B', 'Pilar'),
  ('AR-B', 'Morón'),
  ('AR-B', 'La Matanza'),
  ('AR-B', 'Olavarría'),
  ('AR-B', 'Tandil'),
  ('AR-B', 'Pergamino'),
  ('AR-B', 'Junín'),
  ('AR-B', 'Necochea'),
  ('AR-B', 'Azul'),
  -- Córdoba.
  ('AR-X', 'Córdoba'),
  ('AR-X', 'Villa Carlos Paz'),
  ('AR-X', 'Río Cuarto'),
  ('AR-X', 'Villa María'),
  ('AR-X', 'San Francisco'),
  ('AR-X', 'Alta Gracia'),
  ('AR-X', 'Jesús María'),
  ('AR-X', 'Bell Ville'),
  ('AR-X', 'La Falda'),
  ('AR-X', 'Cosquín'),
  -- Santa Fe.
  ('AR-S', 'Rosario'),
  ('AR-S', 'Santa Fe'),
  ('AR-S', 'Rafaela'),
  ('AR-S', 'Venado Tuerto'),
  ('AR-S', 'Reconquista'),
  ('AR-S', 'Casilda'),
  ('AR-S', 'Villa Gobernador Gálvez'),
  ('AR-S', 'Esperanza'),
  ('AR-S', 'Cañada de Gómez'),
  ('AR-S', 'San Lorenzo'),
  ('AR-S', 'Sunchales'),
  ('AR-S', 'Firmat'),
  ('AR-S', 'Villa Constitución')
ON CONFLICT (provincia_codigo, nombre) DO NOTHING;

COMMENT ON TABLE provincias IS
  'R17 §4 — Catálogo normalizado de provincias AR (ISO 3166-2). Columnas TEXT libres en tablas destino se preservan por auditoría.';
COMMENT ON TABLE localidades IS
  'R17 §4 — Catálogo de localidades/barrios. Unicidad por (provincia_codigo, nombre). Backfill manual (sin fuzzy automático).';
