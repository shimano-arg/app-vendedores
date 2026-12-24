-- ============================================================
-- 019_seguimiento_comercial.sql
-- R15 §9 Bloque C — Modulo 6 Seguimiento comercial.
-- PostgreSQL 16+. Idempotente via CREATE ... IF NOT EXISTS.
--
-- Scope:
--   - visits:  visita/contacto a cliente/tienda (equivalente Firestore
--              /visits/{visitId}).
--   - visit_photos: referencias a fotos (storagePath + metadata). La
--              migracion fisica a Cloud Storage es scope del ADR
--              separado R6 §6 (visits-cloud-storage), NO acá.
--   - tasks:   recordatorios accionables (follow-ups). Separados de
--              visits para desacoplar visita historica de recordatorio.
--
-- Permisos modelados en API layer (requireRole + assertVendorScope).
-- Reglas Firestore originales preservadas:
--   - get:    reader lee todas.
--   - list:   admin/gerente/interno ven todas; vendor ve propias.
--   - create: owner propio, o interno on-behalf de VDE pareja.
--   - update/delete: admin/gerente, o owner, o interno on-behalf.
-- ============================================================

-- ------------------------------------------------------------
-- visits
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS visits (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  cliente_id        TEXT NOT NULL REFERENCES clientes(id) ON DELETE RESTRICT,
  vendedor_id       TEXT NOT NULL REFERENCES vendedores(id) ON DELETE RESTRICT,

  interaction_type  TEXT NOT NULL
                    CHECK (interaction_type IN ('visita','contacto')),
  forma_contacto    TEXT CHECK (forma_contacto IS NULL OR char_length(forma_contacto) BETWEEN 1 AND 32),

  owner_uid         TEXT NOT NULL CHECK (char_length(owner_uid) BETWEEN 1 AND 128),
  created_by_uid    TEXT NOT NULL CHECK (char_length(created_by_uid) BETWEEN 1 AND 128),
  on_behalf_of      BOOLEAN NOT NULL DEFAULT FALSE,

  fecha             DATE NOT NULL,

  tienda            TEXT NOT NULL CHECK (char_length(tienda) BETWEEN 1 AND 256),
  provincia         TEXT CHECK (provincia IS NULL OR char_length(provincia) BETWEEN 1 AND 64),
  localidad         TEXT CHECK (localidad IS NULL OR char_length(localidad) BETWEEN 1 AND 128),

  comentario        TEXT CHECK (comentario IS NULL OR char_length(comentario) BETWEEN 1 AND 2000),

  -- GPS: columnas desnormalizadas para evitar JOIN en el list.
  gps_status        TEXT CHECK (gps_status IS NULL OR gps_status IN ('ok','denied','skipped-quick','error','unavailable')),
  gps_lat           DOUBLE PRECISION CHECK (gps_lat IS NULL OR gps_lat BETWEEN -90 AND 90),
  gps_lon           DOUBLE PRECISION CHECK (gps_lon IS NULL OR gps_lon BETWEEN -180 AND 180),
  gps_accuracy_m    DOUBLE PRECISION CHECK (gps_accuracy_m IS NULL OR gps_accuracy_m >= 0),
  gps_captured_at   TIMESTAMPTZ,
  gps_distance_m    DOUBLE PRECISION CHECK (gps_distance_m IS NULL OR gps_distance_m >= 0),
  gps_ref_lat       DOUBLE PRECISION CHECK (gps_ref_lat IS NULL OR gps_ref_lat BETWEEN -90 AND 90),
  gps_ref_lon       DOUBLE PRECISION CHECK (gps_ref_lon IS NULL OR gps_ref_lon BETWEEN -180 AND 180),
  gps_ref_source    TEXT CHECK (gps_ref_source IS NULL OR char_length(gps_ref_source) BETWEEN 1 AND 64),
  gps_error         TEXT CHECK (gps_error IS NULL OR char_length(gps_error) BETWEEN 1 AND 256),

  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_visits_vendedor    ON visits(vendedor_id, fecha DESC);
CREATE INDEX IF NOT EXISTS idx_visits_cliente     ON visits(cliente_id, fecha DESC);
CREATE INDEX IF NOT EXISTS idx_visits_fecha       ON visits(fecha DESC);
CREATE INDEX IF NOT EXISTS idx_visits_owner_uid   ON visits(owner_uid);
CREATE INDEX IF NOT EXISTS idx_visits_interaction ON visits(interaction_type);

DROP TRIGGER IF EXISTS trg_visits_updated_at ON visits;
CREATE TRIGGER trg_visits_updated_at BEFORE UPDATE ON visits
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- visit_photos
-- Solo METADATA + referencia al storage. Los bytes viven en Cloud
-- Storage (bucket + path). NO guardar base64 aqui.
-- Scope cerrado en ADR R6 §6 (visits-cloud-storage).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS visit_photos (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id        UUID NOT NULL REFERENCES visits(id) ON DELETE CASCADE,

  storage_path    TEXT NOT NULL CHECK (char_length(storage_path) BETWEEN 1 AND 512),
  bucket          TEXT NOT NULL CHECK (char_length(bucket) BETWEEN 1 AND 128),
  mime_type       TEXT NOT NULL
                  CHECK (mime_type IN ('image/jpeg','image/png','image/webp','image/heic')),
  size_bytes      INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 20971520), -- 20 MB
  captured_at     TIMESTAMPTZ,
  sha256          CHAR(64) CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),

  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_visit_photos_visit     ON visit_photos(visit_id);
CREATE INDEX IF NOT EXISTS idx_visit_photos_sha256    ON visit_photos(sha256) WHERE sha256 IS NOT NULL;

-- Cap duro por visita: 20 fotos (alineado con Zod VisitSchema).
-- Uso de index parcial + unique no aplica; aqui chequeamos via trigger.
CREATE OR REPLACE FUNCTION visit_photos_cap_check() RETURNS TRIGGER AS $$
DECLARE
  cnt INTEGER;
BEGIN
  SELECT COUNT(*) INTO cnt FROM visit_photos WHERE visit_id = NEW.visit_id;
  IF cnt >= 20 THEN
    RAISE EXCEPTION 'visit_photos cap exceeded for visit_id=% (max 20)', NEW.visit_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_visit_photos_cap ON visit_photos;
CREATE TRIGGER trg_visit_photos_cap BEFORE INSERT ON visit_photos
  FOR EACH ROW EXECUTE FUNCTION visit_photos_cap_check();

-- ------------------------------------------------------------
-- tasks
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tasks (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  vendedor_id     TEXT NOT NULL REFERENCES vendedores(id) ON DELETE RESTRICT,
  cliente_id      TEXT REFERENCES clientes(id) ON DELETE SET NULL,
  visit_id        UUID REFERENCES visits(id) ON DELETE SET NULL,

  title           TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 256),
  notes           TEXT CHECK (notes IS NULL OR char_length(notes) BETWEEN 1 AND 2000),

  state           TEXT NOT NULL DEFAULT 'pending'
                  CHECK (state IN ('pending','in_progress','done','cancelled')),
  priority        TEXT NOT NULL DEFAULT 'normal'
                  CHECK (priority IN ('low','normal','high')),

  due_date        DATE,
  completed_at    TIMESTAMPTZ,

  created_by_uid  TEXT NOT NULL CHECK (char_length(created_by_uid) BETWEEN 1 AND 128),

  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Invariante: state=done <=> completed_at NOT NULL. state=cancelled
  -- NO fuerza completed_at (legitimo caso: cancelada sin "completar").
  CONSTRAINT tasks_done_requires_completed_at
    CHECK ((state = 'done') = (completed_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_tasks_vendedor_due  ON tasks(vendedor_id, due_date NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_tasks_cliente       ON tasks(cliente_id) WHERE cliente_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_visit         ON tasks(visit_id) WHERE visit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_state         ON tasks(state);
CREATE INDEX IF NOT EXISTS idx_tasks_open_by_vend  ON tasks(vendedor_id, priority, due_date NULLS LAST)
  WHERE state IN ('pending','in_progress');

DROP TRIGGER IF EXISTS trg_tasks_updated_at ON tasks;
CREATE TRIGGER trg_tasks_updated_at BEFORE UPDATE ON tasks
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
