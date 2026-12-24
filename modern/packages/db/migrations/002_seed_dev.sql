-- ============================================================
-- 002_seed_dev.sql
-- Seed de desarrollo con datos sinteticos. SOLO ejecutar en dev/test.
-- Produccion carga desde SAP + migracion Firestore via scripts
-- separados (fuera del scope de este scaffold).
-- ============================================================

INSERT INTO vendedores (id, nombre, email, zona, activo) VALUES
  ('vendedor-1', 'Vendedor 1 (demo)', 'vendedor1@example.test', 'CABA',     TRUE),
  ('vendedor-2', 'Vendedor 2 (demo)', 'vendedor2@example.test', 'GBA Norte', TRUE),
  ('vendedor-3', 'Vendedor 3 (demo)', NULL,                     NULL,        FALSE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO clientes (id, card_code, razon_social, cuit, provincia, localidad, vendedor_id) VALUES
  ('cliente-a', 'C00001', 'Cliente A SRL',     '30123456781', 'Buenos Aires', 'CABA',    'vendedor-1'),
  ('cliente-b', 'C00002', 'Cliente B SA',      '30123456782', 'Buenos Aires', 'La Plata','vendedor-2'),
  ('cliente-c', NULL,     'Cliente C (sin SAP)', NULL,         'Cordoba',      'Cordoba', 'vendedor-1')
ON CONFLICT (id) DO NOTHING;

INSERT INTO stock_snapshots (sku, deposito, libre, reservado, libre_transito, as_of) VALUES
  ('SKU-DEMO-001', '11',  10, 2, 0,  NOW()),
  ('SKU-DEMO-002', '11',  25, 5, 0,  NOW()),
  ('SKU-DEMO-003', '12',   0, 0, 12, NOW())
ON CONFLICT (sku, deposito) DO NOTHING;
