-- ============================================================
-- 004_users.sql
-- R14 §10 Bloque A — Usuarios + Permisos.
--
-- Equivalente conceptual a Firestore /roles/{uid} usado hoy en
-- app-vendedores (ver firestore.rules match /roles/{uid}, lineas
-- 132-200).
--
-- Legacy roles observados: admin | vendedor | reader | vde | viewer |
-- interno | gerente. Para el scaffold R14 §10 normalizamos al set
-- del middleware (apps/api/src/auth/jwt.ts UserRole):
--   'admin' | 'vendedor' | 'reader' | 'vde'
-- Los roles legacy "viewer", "interno", "gerente" se mapean a
-- 'admin' o 'reader' a nivel ETL (fuera del scope del scaffold:
-- los scripts de migracion Firestore→PG viven en otro bloque).
--
-- Idempotente (IF NOT EXISTS). Todas las FKs son ON DELETE SET NULL
-- o RESTRICT para no romper historial.
-- ============================================================

-- ------------------------------------------------------------
-- users
--
-- Representa un usuario autenticable del sistema. PK = uid del
-- proveedor de Auth (Firebase Auth uid o id sintetico en tests).
--
-- vendor_key: para role='vendedor'/'vde' apunta al vendedor
-- asociado. NULL para admin/reader. Enforced por check.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  uid              TEXT PRIMARY KEY CHECK (char_length(uid) BETWEEN 1 AND 128),
  email            TEXT,
  display_name     TEXT CHECK (display_name IS NULL OR char_length(display_name) BETWEEN 1 AND 128),
  role             TEXT NOT NULL
                   CHECK (role IN ('admin','vendedor','reader','vde')),
  vendor_key       TEXT REFERENCES vendedores(id) ON DELETE SET NULL,
  active           BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at    TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Reglas comerciales (alineado con firestore.rules y jwt.ts):
  --   * admin/reader NO deben tener vendor_key.
  --   * vendedor/vde SI deben tener vendor_key (o quedar inactivos).
  -- Cuando active=false permitimos cualquier combinacion (p. ej.
  -- bajas: vendor_key quedo apuntando a un vendedor desactivado).
  CONSTRAINT users_vendor_key_matches_role CHECK (
    active = FALSE
    OR (role IN ('admin','reader') AND vendor_key IS NULL)
    OR (role IN ('vendedor','vde') AND vendor_key IS NOT NULL)
  ),

  -- Email debe ser unico cuando esta presente (CI).
  -- (El UNIQUE INDEX con WHERE se crea abajo porque UNIQUE
  -- constraint no admite expresiones).
  CONSTRAINT users_email_format CHECK (
    email IS NULL OR email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_ci
  ON users(LOWER(email)) WHERE email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_role
  ON users(role) WHERE active;

CREATE INDEX IF NOT EXISTS idx_users_vendor_key
  ON users(vendor_key) WHERE active AND vendor_key IS NOT NULL;

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- permissions
--
-- Capability/resource grid por rol. Catalogo cerrado de permisos
-- que la UI consulta para renderizar navegacion y gatear acciones.
-- Server-side siempre revalida con requireRole() + assertVendorScope.
--
-- (resource, action) es la clave logica. role es el rol que
-- habilita la combinacion. Multiples filas = OR (cualquiera de los
-- roles alcanza).
--
-- Resources iniciales (vease navegacion): 'catalog','productos',
-- 'clientes','vendedores','usuarios','permisos','pedidos'.
-- Actions: 'read','create','update','delete'.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS permissions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resource      TEXT NOT NULL CHECK (
                  resource IN ('catalog','productos','clientes','vendedores','usuarios','permisos','pedidos')
                ),
  action        TEXT NOT NULL CHECK (action IN ('read','create','update','delete')),
  role          TEXT NOT NULL CHECK (role IN ('admin','vendedor','reader','vde')),
  vendor_scoped BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT permissions_unique UNIQUE (resource, action, role)
);

CREATE INDEX IF NOT EXISTS idx_permissions_role_resource
  ON permissions(role, resource);

DROP TRIGGER IF EXISTS trg_permissions_updated_at ON permissions;
CREATE TRIGGER trg_permissions_updated_at BEFORE UPDATE ON permissions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- Seed del grid de permisos default. Idempotente via ON CONFLICT.
-- Regla general: admin = full access. reader = read-only todo lo
-- comercial excepto usuarios/permisos. vendedor = read comercial +
-- write a lo suyo (vendor_scoped=true). vde = read comercial +
-- write en clientes/pedidos del vendorKey.
-- ------------------------------------------------------------
INSERT INTO permissions (resource, action, role, vendor_scoped) VALUES
  -- admin: full
  ('catalog',    'read',   'admin',    FALSE),
  ('catalog',    'create', 'admin',    FALSE),
  ('catalog',    'update', 'admin',    FALSE),
  ('catalog',    'delete', 'admin',    FALSE),
  ('productos',  'read',   'admin',    FALSE),
  ('productos',  'create', 'admin',    FALSE),
  ('productos',  'update', 'admin',    FALSE),
  ('productos',  'delete', 'admin',    FALSE),
  ('clientes',   'read',   'admin',    FALSE),
  ('clientes',   'create', 'admin',    FALSE),
  ('clientes',   'update', 'admin',    FALSE),
  ('clientes',   'delete', 'admin',    FALSE),
  ('vendedores', 'read',   'admin',    FALSE),
  ('vendedores', 'create', 'admin',    FALSE),
  ('vendedores', 'update', 'admin',    FALSE),
  ('vendedores', 'delete', 'admin',    FALSE),
  ('usuarios',   'read',   'admin',    FALSE),
  ('usuarios',   'create', 'admin',    FALSE),
  ('usuarios',   'update', 'admin',    FALSE),
  ('usuarios',   'delete', 'admin',    FALSE),
  ('permisos',   'read',   'admin',    FALSE),
  ('permisos',   'update', 'admin',    FALSE),
  ('pedidos',    'read',   'admin',    FALSE),
  ('pedidos',    'create', 'admin',    FALSE),
  ('pedidos',    'update', 'admin',    FALSE),
  ('pedidos',    'delete', 'admin',    FALSE),
  -- reader: read-only comercial
  ('catalog',    'read',   'reader',   FALSE),
  ('productos',  'read',   'reader',   FALSE),
  ('clientes',   'read',   'reader',   FALSE),
  ('vendedores', 'read',   'reader',   FALSE),
  ('pedidos',    'read',   'reader',   FALSE),
  -- vendedor: read comercial + write scoped
  ('catalog',    'read',   'vendedor', FALSE),
  ('productos',  'read',   'vendedor', FALSE),
  ('clientes',   'read',   'vendedor', TRUE),
  ('clientes',   'update', 'vendedor', TRUE),
  ('vendedores', 'read',   'vendedor', TRUE),
  ('pedidos',    'read',   'vendedor', TRUE),
  ('pedidos',    'create', 'vendedor', TRUE),
  ('pedidos',    'update', 'vendedor', TRUE),
  -- vde: read comercial + write a clientes/pedidos del VDI partner
  ('catalog',    'read',   'vde',      FALSE),
  ('productos',  'read',   'vde',      FALSE),
  ('clientes',   'read',   'vde',      TRUE),
  ('clientes',   'create', 'vde',      TRUE),
  ('pedidos',    'read',   'vde',      TRUE),
  ('pedidos',    'create', 'vde',      TRUE)
ON CONFLICT (resource, action, role) DO NOTHING;
