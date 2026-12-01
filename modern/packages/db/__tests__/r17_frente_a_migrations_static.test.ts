/**
 * R17 Frente A — Static (parse) tests sobre las migrations 021-029.
 *
 * Verifica contratos SIN requerir un Postgres vivo. Para correr contra
 * embedded-postgres levantar REQUIRE_PG=1 (test aparte).
 *
 * Objetivos:
 *   - PKs, FKs, CHECKs y UNIQUEs declarados en el SQL.
 *   - Correcciones R17 §4 aplicadas: `pedidos.state`, cliente_id vía
 *     FK a clientes.id (NO card_code), sync_status default 'unknown',
 *     synced_at NO inicializado a NOW(), facturas mínimas.
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIG = join(__dirname, '..', 'migrations');

function readMig(name: string): string {
  return readFileSync(join(MIG, name), 'utf8');
}

describe('R17 Frente A — 021_geo_catalogo.sql', () => {
  const sql = readMig('021_geo_catalogo.sql');

  it('declara provincias con PK codigo y UNIQUE parcial iso_3166_2', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS provincias/);
    expect(sql).toMatch(/codigo\s+TEXT PRIMARY KEY/);
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS uq_provincias_iso_3166_2\s+ON provincias\(iso_3166_2\) WHERE iso_3166_2 IS NOT NULL/,
    );
  });

  it('declara localidades con UNIQUE (provincia_codigo, nombre)', () => {
    expect(sql).toMatch(
      /CONSTRAINT uq_localidades_prov_nombre UNIQUE \(provincia_codigo, nombre\)/,
    );
  });

  it('ALTER clientes/visits/repartos agrega columnas FK sin remover TEXT libres', () => {
    expect(sql).toMatch(/ALTER TABLE clientes[\s\S]*ADD COLUMN IF NOT EXISTS provincia_codigo/);
    expect(sql).toMatch(/ALTER TABLE visits[\s\S]*ADD COLUMN IF NOT EXISTS provincia_codigo/);
    expect(sql).toMatch(/ALTER TABLE repartos[\s\S]*ADD COLUMN IF NOT EXISTS provincia_codigo/);
    // Nunca drop de columnas TEXT libres:
    expect(sql).not.toMatch(/DROP COLUMN provincia\b/);
    expect(sql).not.toMatch(/DROP COLUMN localidad\b/);
  });

  it('declara trigger assert_geo_coherence para clientes/visits/repartos', () => {
    expect(sql).toMatch(/FUNCTION assert_geo_coherence/);
    expect(sql).toMatch(/trg_clientes_geo_coherence/);
    expect(sql).toMatch(/trg_visits_geo_coherence/);
    expect(sql).toMatch(/trg_repartos_geo_coherence/);
  });

  it('seed 24 provincias AR (ISO 3166-2)', () => {
    // Contar distintas AR-X en INSERT. 24 líneas con AR-<letra>.
    const matches = sql.match(/\('AR-[A-Z]{1,3}',\s+'/g) ?? [];
    // 24 provincias del seed provincias + referencias en localidades (muchas).
    // Verificamos al menos 24 distintos códigos en el INSERT a provincias.
    const provinciasInsert = sql.split('INSERT INTO provincias')[1]?.split('ON CONFLICT')[0] ?? '';
    const codigos = new Set(provinciasInsert.match(/AR-[A-Z]{1,3}/g) ?? []);
    expect(codigos.size).toBeGreaterThanOrEqual(24);
    expect(matches.length).toBeGreaterThanOrEqual(24);
  });

  it('NO ejecuta coincidencias fuzzy automáticas en backfill', () => {
    // No debe haber UPDATE clientes SET provincia_codigo = ... FROM localidades/provincias.
    expect(sql).not.toMatch(/UPDATE clientes\s+SET\s+provincia_codigo/i);
    expect(sql).not.toMatch(/UPDATE visits\s+SET\s+provincia_codigo/i);
  });
});

describe('R17 Frente A — 022_catalogo_jerarquia.sql', () => {
  const sql = readMig('022_catalogo_jerarquia.sql');

  it('familias con marca enum y PK codigo', () => {
    expect(sql).toMatch(
      /marca\s+TEXT NOT NULL CHECK \(marca IN \('SHIMANO','PESCA','BIKE','OTROS'\)\)/,
    );
    expect(sql).toMatch(/codigo\s+TEXT PRIMARY KEY/);
  });

  it('subfamilias referencia familias con slug regex-constrained', () => {
    expect(sql).toMatch(/slug\s+TEXT PRIMARY KEY CHECK \(slug ~ '\^\[a-z0-9\]/);
    expect(sql).toMatch(/familia_codigo TEXT NOT NULL REFERENCES familias\(codigo\)/);
  });

  it('ALTER productos agrega familia_codigo + subfamilia_slug sin dropear TEXT libres', () => {
    expect(sql).toMatch(
      /ALTER TABLE productos[\s\S]*ADD COLUMN IF NOT EXISTS familia_codigo/,
    );
    expect(sql).toMatch(
      /ALTER TABLE productos[\s\S]*ADD COLUMN IF NOT EXISTS subfamilia_slug/,
    );
    expect(sql).not.toMatch(/ALTER TABLE productos[\s\S]*DROP COLUMN familia\b/);
    expect(sql).not.toMatch(/ALTER TABLE productos[\s\S]*DROP COLUMN subfamilia\b/);
  });

  it('seed familias inicializa marca=OTROS (sin inferir)', () => {
    expect(sql).toMatch(/'OTROS'::TEXT\s+AS marca/);
  });
});

describe('R17 Frente A — 023_depositos.sql', () => {
  const sql = readMig('023_depositos.sql');

  it('depositos tipo enum (fisico/transito/virtual)', () => {
    expect(sql).toMatch(/tipo\s+TEXT NOT NULL CHECK \(tipo IN \('fisico','transito','virtual'\)\)/);
  });

  it('seed incluye 11 (fisico) y 12 (transito)', () => {
    expect(sql).toMatch(/\('11',\s+'Principal \(físico\)',\s+'fisico'/);
    expect(sql).toMatch(/\('12',\s+'Tránsito \(Pablo\)',\s+'transito'/);
  });

  it('agrega FK deposito_codigo a pedido_lineas / stock_asignado / reparto_items', () => {
    expect(sql).toMatch(
      /ALTER TABLE pedido_lineas[\s\S]*ADD COLUMN IF NOT EXISTS deposito_codigo/,
    );
    expect(sql).toMatch(
      /ALTER TABLE stock_asignado[\s\S]*ADD COLUMN IF NOT EXISTS deposito_codigo/,
    );
    expect(sql).toMatch(
      /ALTER TABLE reparto_items[\s\S]*ADD COLUMN IF NOT EXISTS deposito_codigo/,
    );
  });

  it('NO drop de stock_asignado.deposito (TEXT libre)', () => {
    expect(sql).not.toMatch(/ALTER TABLE stock_asignado[\s\S]*DROP COLUMN deposito\b/);
  });
});

describe('R17 Frente A — 024_facturas_nc_referencia.sql (SAP+BQ son SSOT)', () => {
  const sql = readMig('024_facturas_nc_referencia.sql');

  it('solo tabla factura_referencias minimal (sin duplicar histórico)', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS factura_referencias/);
    // No debe haber monto, iva, lineas:
    expect(sql).not.toMatch(/\bmonto_total\b/i);
    expect(sql).not.toMatch(/\biva_total\b/i);
    expect(sql).not.toMatch(/factura_lineas/i);
  });

  it('PK compuesta (doc_type, doc_num, series)', () => {
    expect(sql).toMatch(/PRIMARY KEY \(doc_type, doc_num, series\)/);
  });

  it('pedido_id FK a pedidos.id (UUID), no referencia card_code', () => {
    expect(sql).toMatch(/pedido_id\s+UUID REFERENCES pedidos\(id\)/);
    expect(sql).not.toMatch(/REFERENCES clientes\(card_code\)/);
  });

  it('doc_type incluye NC y ND (con signo aritmético preservado en BQ)', () => {
    expect(sql).toMatch(/doc_type IN \('FA','FB','FC','NC','ND','OTRO'\)/);
  });
});

describe('R17 Frente A — 025_target_altas_normalize.sql', () => {
  const sql = readMig('025_target_altas_normalize.sql');

  it('target_altas_items tiene PK compuesta (vendedor_id, year, month, cliente_id)', () => {
    expect(sql).toMatch(/PRIMARY KEY \(vendedor_id, year, month, cliente_id\)/);
  });

  it('cliente_id FK apunta a clientes(id), NO a card_code', () => {
    expect(sql).toMatch(/cliente_id\s+TEXT NOT NULL REFERENCES clientes\(id\)/);
    expect(sql).not.toMatch(/REFERENCES clientes\(card_code\)/);
  });

  it('migración preserva target_altas.alta_ids (no DROP)', () => {
    expect(sql).not.toMatch(/ALTER TABLE target_altas\s+DROP/i);
    expect(sql).not.toMatch(/DROP TABLE target_altas\b/i);
  });

  it('VIEW target_altas_legacy devuelve shape compatible {vendedor_id, year, month, alta_ids[]}', () => {
    expect(sql).toMatch(/CREATE OR REPLACE VIEW target_altas_legacy/);
    expect(sql).toMatch(/ARRAY_AGG\(cliente_id ORDER BY added_at\)/);
    expect(sql).toMatch(/AS alta_ids/);
  });

  it('solo migra alta_ids que coinciden con clientes.id (no fuzzy)', () => {
    expect(sql).toMatch(
      /unnested\.alta_id IN \(SELECT id FROM clientes\)/,
    );
  });
});

describe('R17 Frente A PR-026 — 026_sync_fields.sql', () => {
  const sql = readMig('026_sync_fields.sql');

  it('sync_status DEFAULT "unknown" (NO "ok") en clientes/productos/vendedores', () => {
    const pattern = /sync_status\s+TEXT NOT NULL DEFAULT 'unknown'/g;
    const matches = sql.match(pattern) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(3); // clientes + productos + vendedores
    // NO debe existir DEFAULT 'ok' sobre sync_status:
    expect(sql).not.toMatch(/sync_status\s+TEXT NOT NULL DEFAULT 'ok'/);
  });

  it('synced_at columna TIMESTAMPTZ SIN default (NULL implícito, no NOW())', () => {
    // Accept both en-dash and plain dash.
    expect(sql).toMatch(/synced_at\s+TIMESTAMPTZ,?\s*$/m);
    expect(sql).not.toMatch(/synced_at\s+TIMESTAMPTZ\s+NOT NULL\s+DEFAULT NOW\(\)/);
    expect(sql).not.toMatch(/synced_at\s+TIMESTAMPTZ\s+DEFAULT NOW\(\)/);
  });

  it('CHECK enumera 6 estados incluido "unknown"', () => {
    expect(sql).toMatch(
      /sync_status IN \('unknown','pending','ok','stale','error','disabled'\)/,
    );
  });

  it('sync_runs incluye delta_mode y status enum', () => {
    expect(sql).toMatch(/delta_mode\s+BOOLEAN NOT NULL DEFAULT FALSE/);
    expect(sql).toMatch(/status IN \('running','ok','partial','failed','aborted'\)/);
  });

  it('trigger prevent_stale_sync_overwrite sobre clientes/productos/vendedores', () => {
    expect(sql).toMatch(/FUNCTION prevent_stale_sync_overwrite/);
    expect(sql).toMatch(/trg_clientes_prevent_stale/);
    expect(sql).toMatch(/trg_productos_prevent_stale/);
    expect(sql).toMatch(/trg_vendedores_prevent_stale/);
    // El guard retorna OLD cuando new.source_updated_at < old
    expect(sql).toMatch(/NEW\.source_updated_at < OLD\.source_updated_at[\s\S]*RETURN OLD/);
  });
});

describe('R17 Frente A PR-027 — 027_buyer_uq.sql', () => {
  const sql = readMig('027_buyer_uq.sql');

  it('UNIQUE adicional (card_code, window_months, sku) sin alterar la PK', () => {
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS uq_buyer_top_sku_card_window_sku/,
    );
    expect(sql).toMatch(
      /ON client_buyer_stats_top_sku\(card_code, window_months, sku\)/,
    );
    // No alteramos la PK existente:
    expect(sql).not.toMatch(/ALTER TABLE client_buyer_stats_top_sku[\s\S]*DROP CONSTRAINT/);
  });

  it('cleanup previo preserva fila con rank_pos más bajo', () => {
    expect(sql).toMatch(/ROW_NUMBER\(\) OVER \(\s*PARTITION BY card_code, window_months, sku/);
    expect(sql).toMatch(/ORDER BY rank_pos ASC/);
  });
});

describe('R17 Frente A PR-028 — 028_updated_at_backfill.sql', () => {
  const sql = readMig('028_updated_at_backfill.sql');

  it('agrega updated_at + trigger a 5 tablas mutables', () => {
    const tables = [
      'pedido_lineas',
      'stock_asignado',
      'backorder_items',
      'waitlist_items',
      'reparto_items',
    ];
    for (const t of tables) {
      expect(sql).toMatch(
        new RegExp(`ALTER TABLE ${t}[\\s\\S]*ADD COLUMN IF NOT EXISTS updated_at`),
      );
      expect(sql).toMatch(new RegExp(`trg_${t}_updated_at`));
    }
  });

  it('NO aplica trigger a tablas append-only (stock_reservations, forecast_point)', () => {
    expect(sql).not.toMatch(/ALTER TABLE stock_reservations[\s\S]*updated_at/);
    expect(sql).not.toMatch(/ALTER TABLE forecast_point[\s\S]*updated_at/);
    expect(sql).not.toMatch(/ALTER TABLE _migrations[\s\S]*updated_at/);
  });
});

describe('R17 Frente A PR-029 — 029_indexes_v_planner.sql', () => {
  const sql = readMig('029_indexes_v_planner.sql');

  it('usa pedidos.state (NO pedidos.estado)', () => {
    // Solo debe aparecer "pedidos(state" (header), nunca "pedidos(estado":
    expect(sql).toMatch(/ON pedidos\(state,/);
    expect(sql).not.toMatch(/ON pedidos\(estado/);
  });

  it('idx_pedidos_state_vendedor filtrado al conjunto de Kanban', () => {
    expect(sql).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_pedidos_state_vendedor[\s\S]*WHERE state IN/,
    );
  });

  it('idx_pedido_lineas_pedido_id_estado usa columna real "estado"', () => {
    // La columna real en PG es `estado`, no `state`. Nombre de índice refleja esto.
    expect(sql).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_pedido_lineas_pedido_id_estado[\s\S]*ON pedido_lineas\(pedido_id, estado\)/,
    );
  });

  it('comentario documenta corrección R17 §4 sobre column name', () => {
    expect(sql).toMatch(/R17 §4/);
    expect(sql).toMatch(/column name|columna header|Columna/i);
  });
});

describe('R17 Frente A — orden de migraciones', () => {
  const EXPECTED: Record<string, string> = {
    '021': '021_geo_catalogo.sql',
    '022': '022_catalogo_jerarquia.sql',
    '023': '023_depositos.sql',
    '024': '024_facturas_nc_referencia.sql',
    '025': '025_target_altas_normalize.sql',
    '026': '026_sync_fields.sql',
    '027': '027_buyer_uq.sql',
    '028': '028_updated_at_backfill.sql',
    '029': '029_indexes_v_planner.sql',
  };

  it('021-029 existen con numeración correcta', () => {
    for (const name of Object.values(EXPECTED)) {
      // readFileSync throws si no existe
      expect(() => readFileSync(join(MIG, name), 'utf8')).not.toThrow();
    }
  });

  it('023 declara dependencias correctas (depositos.provincia_codigo → provincias)', () => {
    const sql = readMig('023_depositos.sql');
    expect(sql).toMatch(/provincia_codigo\s+TEXT REFERENCES provincias\(codigo\)/);
  });
});
