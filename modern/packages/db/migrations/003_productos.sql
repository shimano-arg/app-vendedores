-- ============================================================
-- 003_productos.sql
-- Modulo Catalogo: tabla productos + indices.
-- Idempotente (IF NOT EXISTS).
-- ============================================================

CREATE TABLE IF NOT EXISTS productos (
  sku           TEXT PRIMARY KEY CHECK (sku ~ '^[A-Za-z0-9-]{3,32}$'),
  nombre        TEXT NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 256),
  marca         TEXT CHECK (marca IS NULL OR marca IN ('SHIMANO','PESCA','BIKE','OTROS')),
  familia       TEXT,
  subfamilia    TEXT,
  precio_lista  NUMERIC(14,2) NOT NULL CHECK (precio_lista >= 0),
  moneda        TEXT NOT NULL DEFAULT 'ARS' CHECK (moneda IN ('ARS','USD')),
  activo        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Busqueda por marca/familia (filtros UI).
CREATE INDEX IF NOT EXISTS idx_productos_marca    ON productos(marca) WHERE activo;
CREATE INDEX IF NOT EXISTS idx_productos_familia  ON productos(familia) WHERE activo;

-- Busqueda fuzzy por nombre (Catalogo "consulta de productos").
CREATE INDEX IF NOT EXISTS idx_productos_nombre_trgm
  ON productos USING GIN (nombre gin_trgm_ops);

-- Trigger updated_at (usa set_updated_at creada en 001_init.sql).
DROP TRIGGER IF EXISTS trg_productos_updated_at ON productos;
CREATE TRIGGER trg_productos_updated_at BEFORE UPDATE ON productos
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
