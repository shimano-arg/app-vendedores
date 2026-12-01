-- ============================================================
-- 024_facturas_nc_referencia.sql
-- R17 Frente A — Referencia mínima a facturas / notas de crédito.
--
-- DECISIÓN R17 §4 PR-024: SAP + BigQuery son SSOT (single source of
-- truth) para el histórico de facturación. NO duplicamos línea por
-- línea en PG: es carísimo, drifta, y para analytics ya tenemos
-- v_ventas_lineas + v_rentabilidad_pesca (BQ) y las vistas SAP.
--
-- Esta tabla es una TABLA DE REFERENCIA mínima para tracking cruzado
-- entre pedido (app) ↔ documento SAP (factura/NC) sin duplicar monto,
-- líneas, descuentos, impuestos.
--
--   - Cliente_id NO va acá: se deriva vía pedidos.cliente_id.
--   - Monto, líneas, iva NO van acá: viven en SAP/BQ.
--   - NC con doc_type='CN' y signo aritmético negativo se trata en BQ.
--
-- Casos de uso soportados:
--   1. Planner Kanban muestra "factura 12345" sin copiar el detalle.
--   2. Auditoría: ¿qué pedido_id generó el doc 12345 serie A?
--   3. Reconciliación syncSapInvoicesToApp sin duplicar schema.
--
-- Idempotente (IF NOT EXISTS).
-- ============================================================

CREATE TABLE IF NOT EXISTS factura_referencias (
  doc_type     TEXT NOT NULL CHECK (doc_type IN ('FA','FB','FC','NC','ND','OTRO')),
  doc_num      BIGINT NOT NULL CHECK (doc_num > 0),
  series       TEXT NOT NULL DEFAULT 'A' CHECK (char_length(series) BETWEEN 1 AND 8),

  pedido_id    UUID REFERENCES pedidos(id) ON DELETE SET NULL,
  -- NO duplicamos cliente_id: se deriva via pedidos.cliente_id. Si el
  -- pedido_id es NULL (NC huérfana desde SAP), queda sin referencia
  -- cruzada local; esperada excepcion que se audita en BQ.

  emitted_at   TIMESTAMPTZ NOT NULL,
  source       TEXT NOT NULL DEFAULT 'sap' CHECK (source IN ('sap','manual','sync')),

  -- Enlace opcional para NC: documento que reemplaza o acredita.
  references_doc_type TEXT CHECK (references_doc_type IS NULL OR references_doc_type IN ('FA','FB','FC','NC','ND','OTRO')),
  references_doc_num  BIGINT CHECK (references_doc_num IS NULL OR references_doc_num > 0),
  references_series   TEXT CHECK (references_series IS NULL OR char_length(references_series) BETWEEN 1 AND 8),

  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  PRIMARY KEY (doc_type, doc_num, series)
);

CREATE INDEX IF NOT EXISTS idx_factura_ref_pedido
  ON factura_referencias(pedido_id) WHERE pedido_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_factura_ref_emitted
  ON factura_referencias(emitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_factura_ref_source
  ON factura_referencias(source, emitted_at DESC);

-- NC: cuando doc_type IN ('NC') las columnas references_* SUGIEREN el
-- documento al que acredita. Invariante blanda (no NOT NULL) porque
-- hay NC sin referencia directa en SAP.
ALTER TABLE factura_referencias
  DROP CONSTRAINT IF EXISTS chk_factura_ref_nc_self;
ALTER TABLE factura_referencias
  ADD CONSTRAINT chk_factura_ref_nc_self CHECK (
    NOT (doc_type = 'NC'
         AND doc_num = references_doc_num
         AND series = COALESCE(references_series, series)
         AND references_doc_type = 'NC')
  );

DROP TRIGGER IF EXISTS trg_factura_ref_updated_at ON factura_referencias;
CREATE TRIGGER trg_factura_ref_updated_at BEFORE UPDATE ON factura_referencias
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE factura_referencias IS
  'R17 §4 PR-024 — Referencia mínima pedido ↔ documento SAP. SAP+BQ son SSOT del histórico; aquí solo PK (doc_type,doc_num,series) + pedido_id. NC negativa se mantiene aritméticamente en BQ.';
