/**
 * R17 Frente A — Integration tests contra Postgres real (embedded o docker).
 *
 * Solo corren cuando REQUIRE_PG=1 (el runner por defecto los saltea con
 * .skip() para no colgar la suite si no hay PG). Patrón alineado con
 * tests/functions/auth-secrets-emulator.test.js del legacy.
 *
 * Objetivos:
 *   - Idempotencia: aplicar 021-029 dos veces sin fallar.
 *   - PK, FK, CHECK y UNIQUE constraints son enforced en runtime.
 *   - Trigger prevent_stale_sync_overwrite ignora writes más viejos.
 *   - target_altas_items PK compuesta funciona; la VIEW legacy devuelve
 *     el shape esperado.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool as PgPool } from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIG = join(__dirname, '..', 'migrations');
const REQUIRE_PG = process.env.REQUIRE_PG === '1';

// Si REQUIRE_PG no está, usamos describe.skip() para no cargar `pg`.
const d = REQUIRE_PG ? describe : describe.skip;

d('R17 Frente A — Integration (PG)', () => {
  let pool: PgPool;

  beforeAll(async () => {
    const { Pool } = await import('pg');
    pool = new Pool({
      host: process.env.POSTGRES_HOST ?? 'localhost',
      port: Number(process.env.POSTGRES_PORT ?? 5432),
      database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
      user: process.env.POSTGRES_USER ?? 'postgres',
      password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
    });
    // Aplicar todas las migraciones (idempotentes).
    const files = readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      const sql = readFileSync(join(MIG, f), 'utf8');
      await pool.query(sql);
    }
    // Re-correr las 021-029 (idempotencia).
    for (const f of files.filter((x) => /^(02[1-9])_/.test(x))) {
      const sql = readFileSync(join(MIG, f), 'utf8');
      await pool.query(sql);
    }
  }, 60_000);

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('provincias 24 filas AR + seed localidades >= 50', async () => {
    const { rows: p } = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM provincias WHERE pais_iso = 'AR'",
    );
    expect(p[0].n).toBeGreaterThanOrEqual(24);
    const { rows: l } = await pool.query<{ n: number }>(
      'SELECT COUNT(*)::int AS n FROM localidades',
    );
    expect(l[0].n).toBeGreaterThanOrEqual(50);
  });

  it('geo coherence trigger rechaza mismatch provincia_codigo', async () => {
    const { rows: locCba } = await pool.query<{ id: number }>(
      "SELECT id FROM localidades WHERE nombre = 'Córdoba' AND provincia_codigo = 'AR-X' LIMIT 1",
    );
    expect(locCba.length).toBe(1);

    // Preparamos un vendedor y cliente de prueba.
    await pool.query(
      `INSERT INTO vendedores (id, nombre) VALUES ('V-R17-TEST','V R17 Test')
       ON CONFLICT (id) DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO clientes (id, razon_social) VALUES ('CLI-R17-TEST','Cli R17 Test')
       ON CONFLICT (id) DO NOTHING`,
    );

    // mismatch: provincia_codigo AR-B pero localidad_id es Córdoba (AR-X).
    await expect(
      pool.query(
        `UPDATE clientes SET provincia_codigo = 'AR-B', localidad_id = $1 WHERE id = 'CLI-R17-TEST'`,
        [locCba[0].id],
      ),
    ).rejects.toThrow();
  });

  it('depositos 11 y 12 seeded con tipo correcto', async () => {
    const { rows } = await pool.query<{ codigo: string; tipo: string }>(
      "SELECT codigo, tipo FROM depositos WHERE codigo IN ('11','12') ORDER BY codigo",
    );
    expect(rows).toEqual([
      { codigo: '11', tipo: 'fisico' },
      { codigo: '12', tipo: 'transito' },
    ]);
  });

  it('familias/subfamilias enum marca enforced', async () => {
    await expect(
      pool.query(
        "INSERT INTO familias (codigo, nombre, marca) VALUES ('X-R17','X','INVALID')",
      ),
    ).rejects.toThrow();
  });

  it('sync_status default "unknown" (NO "ok") en clientes nuevos', async () => {
    await pool.query(
      `INSERT INTO clientes (id, razon_social) VALUES ('CLI-R17-SYNC','Test sync')
       ON CONFLICT (id) DO NOTHING`,
    );
    const { rows } = await pool.query<{ sync_status: string; synced_at: Date | null }>(
      "SELECT sync_status, synced_at FROM clientes WHERE id = 'CLI-R17-SYNC'",
    );
    expect(rows[0].sync_status).toBe('unknown');
    expect(rows[0].synced_at).toBeNull();
  });

  it('prevent_stale_sync_overwrite ignora source_updated_at más viejo', async () => {
    await pool.query(
      `UPDATE clientes SET source_updated_at = '2026-11-30T00:00:00Z' WHERE id = 'CLI-R17-SYNC'`,
    );
    // Intentar escribir un timestamp más viejo:
    await pool.query(
      `UPDATE clientes SET source_updated_at = '2024-01-01T00:00:00Z', razon_social = 'OVERWRITTEN?' WHERE id = 'CLI-R17-SYNC'`,
    );
    const { rows } = await pool.query<{ source_updated_at: Date; razon_social: string }>(
      "SELECT source_updated_at, razon_social FROM clientes WHERE id = 'CLI-R17-SYNC'",
    );
    // El guard retorna OLD → source_updated_at se mantiene en 2026-11-30 y razón social NO cambia.
    expect(rows[0].source_updated_at.toISOString().startsWith('2026-11-30')).toBe(true);
    expect(rows[0].razon_social).not.toBe('OVERWRITTEN?');
  });

  it('target_altas_items PK compuesta funciona + rechaza duplicados', async () => {
    await pool.query(
      `INSERT INTO target_altas_items (vendedor_id, year, month, cliente_id)
       VALUES ('V-R17-TEST', 2026, 11, 'CLI-R17-TEST')
       ON CONFLICT DO NOTHING`,
    );
    await expect(
      pool.query(
        `INSERT INTO target_altas_items (vendedor_id, year, month, cliente_id)
         VALUES ('V-R17-TEST', 2026, 11, 'CLI-R17-TEST')`,
      ),
    ).rejects.toThrow(/duplicate key|unique/i);
  });

  it('VIEW target_altas_legacy devuelve array por (vendedor, year, month)', async () => {
    const { rows } = await pool.query<{ alta_ids: string[] }>(
      "SELECT alta_ids FROM target_altas_legacy WHERE vendedor_id='V-R17-TEST' AND year=2026 AND month=11",
    );
    expect(rows[0].alta_ids).toContain('CLI-R17-TEST');
  });

  it('factura_referencias PK (doc_type, doc_num, series) rechaza duplicados', async () => {
    await pool.query(
      `INSERT INTO factura_referencias (doc_type, doc_num, series, emitted_at)
       VALUES ('FA', 999001, 'A', NOW())
       ON CONFLICT DO NOTHING`,
    );
    await expect(
      pool.query(
        `INSERT INTO factura_referencias (doc_type, doc_num, series, emitted_at)
         VALUES ('FA', 999001, 'A', NOW())`,
      ),
    ).rejects.toThrow();
  });

  it('client_buyer_stats_top_sku UNIQUE sku × ventana (PR-027)', async () => {
    // Preparar card_code + window row.
    await pool.query(
      `INSERT INTO client_buyer_stats (card_code) VALUES ('CARD-R17-TEST')
       ON CONFLICT (card_code) DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO client_buyer_stats_window (card_code, window_months) VALUES ('CARD-R17-TEST', 12)
       ON CONFLICT DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO client_buyer_stats_top_sku (card_code, window_months, rank_pos, sku, nombre, categoria)
       VALUES ('CARD-R17-TEST', 12, 1, 'SKU-R17-DUP', 'SKU R17 dup', 'OTRO')
       ON CONFLICT DO NOTHING`,
    );
    await expect(
      pool.query(
        `INSERT INTO client_buyer_stats_top_sku (card_code, window_months, rank_pos, sku, nombre, categoria)
         VALUES ('CARD-R17-TEST', 12, 2, 'SKU-R17-DUP', 'SKU R17 dup', 'OTRO')`,
      ),
    ).rejects.toThrow(/uq_buyer_top_sku_card_window_sku|unique/i);
  });

  it('indices PR-029 presentes con columna correcta', async () => {
    const { rows } = await pool.query<{ indexname: string; indexdef: string }>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' AND indexname IN ('idx_pedidos_state_vendedor','idx_pedido_lineas_pedido_id_estado')",
    );
    expect(rows.length).toBe(2);
    const stateIdx = rows.find((r) => r.indexname === 'idx_pedidos_state_vendedor');
    expect(stateIdx?.indexdef).toMatch(/\(state, vendedor_id/);
    const linesIdx = rows.find(
      (r) => r.indexname === 'idx_pedido_lineas_pedido_id_estado',
    );
    expect(linesIdx?.indexdef).toMatch(/\(pedido_id, estado\)/);
  });

  it('idempotencia: re-aplicar 028 no falla (ADD COLUMN IF NOT EXISTS)', async () => {
    const sql = readFileSync(join(MIG, '028_updated_at_backfill.sql'), 'utf8');
    await expect(pool.query(sql)).resolves.toBeDefined();
  });
});
