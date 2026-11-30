-- ============================================================
-- 001_init.sql
-- Migration inicial: schema minimo para App Vendedores Shimano.
-- PostgreSQL 16+. Idempotente via CREATE ... IF NOT EXISTS.
-- ============================================================

-- Extensiones utiles.
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";    -- busqueda fuzzy en razon_social
CREATE EXTENSION IF NOT EXISTS "pgcrypto";   -- gen_random_uuid() alternativa

-- ------------------------------------------------------------
-- vendedores
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vendedores (
  id          TEXT PRIMARY KEY,
  nombre      TEXT NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 128),
  email       TEXT,
  zona        TEXT,
  activo      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vendedores_zona ON vendedores(zona) WHERE activo;
CREATE INDEX IF NOT EXISTS idx_vendedores_email ON vendedores(LOWER(email)) WHERE email IS NOT NULL;

-- ------------------------------------------------------------
-- clientes
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS clientes (
  id            TEXT PRIMARY KEY,
  card_code     TEXT,
  razon_social  TEXT NOT NULL,
  cuit          CHAR(11),
  provincia     TEXT,
  localidad     TEXT,
  vendedor_id   TEXT REFERENCES vendedores(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT clientes_cuit_digits CHECK (cuit IS NULL OR cuit ~ '^[0-9]{11}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_clientes_card_code ON clientes(card_code) WHERE card_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_clientes_vendedor_id ON clientes(vendedor_id);
CREATE INDEX IF NOT EXISTS idx_clientes_razon_social_trgm ON clientes USING GIN (razon_social gin_trgm_ops);

-- ------------------------------------------------------------
-- pedidos (header)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pedidos (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendedor_id  TEXT NOT NULL REFERENCES vendedores(id) ON DELETE RESTRICT,
  cliente_id   TEXT NOT NULL REFERENCES clientes(id)   ON DELETE RESTRICT,
  state        TEXT NOT NULL DEFAULT 'pending'
               CHECK (state IN ('draft','pending','confirmed','backorder','invoiced','cancelled')),
  doc_num      INTEGER,
  notas        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pedidos_state         ON pedidos(state);
CREATE INDEX IF NOT EXISTS idx_pedidos_vendedor      ON pedidos(vendedor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pedidos_cliente       ON pedidos(cliente_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pedidos_doc_num ON pedidos(doc_num) WHERE doc_num IS NOT NULL;

-- ------------------------------------------------------------
-- pedido_lineas
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pedido_lineas (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pedido_id        UUID NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  sku              TEXT NOT NULL,
  cantidad         INTEGER NOT NULL CHECK (cantidad > 0),
  precio_unitario  NUMERIC(14,2) NOT NULL CHECK (precio_unitario >= 0),
  origen           TEXT CHECK (origen IN ('app','sap','asig')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pedido_lineas_pedido ON pedido_lineas(pedido_id);
CREATE INDEX IF NOT EXISTS idx_pedido_lineas_sku    ON pedido_lineas(sku);

-- ------------------------------------------------------------
-- stock_snapshots
-- Replica no-authoritative del stock SAP.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_snapshots (
  sku             TEXT NOT NULL,
  deposito        TEXT NOT NULL,
  libre           INTEGER NOT NULL CHECK (libre >= 0),
  reservado       INTEGER NOT NULL CHECK (reservado >= 0),
  libre_transito  INTEGER NOT NULL DEFAULT 0 CHECK (libre_transito >= 0),
  as_of           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (sku, deposito)
);

CREATE INDEX IF NOT EXISTS idx_stock_snapshots_as_of ON stock_snapshots(as_of DESC);

-- ------------------------------------------------------------
-- Trigger generico updated_at
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_vendedores_updated_at ON vendedores;
CREATE TRIGGER trg_vendedores_updated_at BEFORE UPDATE ON vendedores
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_clientes_updated_at ON clientes;
CREATE TRIGGER trg_clientes_updated_at BEFORE UPDATE ON clientes
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_pedidos_updated_at ON pedidos;
CREATE TRIGGER trg_pedidos_updated_at BEFORE UPDATE ON pedidos
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- NOTIFY para realtime (ver ADR-0006).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION notify_pedido_change() RETURNS TRIGGER AS $$
BEGIN
  PERFORM pg_notify(
    'pedidos_channel',
    json_build_object(
      'op', TG_OP,
      'id', COALESCE(NEW.id, OLD.id),
      'state', COALESCE(NEW.state, OLD.state),
      'vendedor_id', COALESCE(NEW.vendedor_id, OLD.vendedor_id)
    )::text
  );
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_pedidos_notify ON pedidos;
CREATE TRIGGER trg_pedidos_notify AFTER INSERT OR UPDATE OR DELETE ON pedidos
  FOR EACH ROW EXECUTE FUNCTION notify_pedido_change();
