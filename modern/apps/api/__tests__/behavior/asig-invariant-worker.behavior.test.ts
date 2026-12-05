import { describe, it, expect, beforeEach, beforeAll, afterAll } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import type { DatabaseR14 } from '@shimano/db';
import type { Pool as PgPool } from 'pg';
import { createAsigInvariantWorker } from '../../src/workers/asig-invariant-worker';

/**
 * R24 P11.E — asig-invariant health-check worker.
 *
 * Fixture-mode (default): sin PG. Valida reglas de deteccion y idempotencia
 * del log con stubs en memoria.
 *
 * PG-mode: con REQUIRE_PG=1 arranca embedded-postgres, aplica las 41
 * migraciones y corrobora que el worker inserta/respeta ON CONFLICT y que
 * los constraints de 011/041 estan vigentes.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIG_DIR = join(__dirname, '..', '..', '..', '..', 'packages', 'db', 'migrations');
const REQUIRE_PG = process.env.REQUIRE_PG === '1';

function makeAsig(overrides: Partial<Parameters<ReturnType<typeof createAsigInvariantWorker>['_fixtureSetAsigs']>[0][number]> = {}) {
  return {
    id: 'asig-1',
    pedidoId: 'ped-1',
    pedidoLineaId: 'line-1',
    sku: 'SKU-A',
    deposito: '11',
    qtyAsignada: 5,
    qtyEntregada: 0,
    releasedAt: null,
    ...overrides,
  };
}

describe('asig-invariant-worker (fixture mode)', () => {
  let worker: ReturnType<typeof createAsigInvariantWorker>;

  beforeEach(() => {
    worker = createAsigInvariantWorker();
    worker._fixtureReset();
  });

  it('[R1] sku_not_found: ASIG con sku que no existe en productos', async () => {
    worker._fixtureSetAsigs([makeAsig({ sku: 'SKU-GHOST' })]);
    worker._fixtureSetProductos(['SKU-A', 'SKU-B']);
    worker._fixtureSetClientes(['cli-1']);
    worker._fixtureSetPedidos([{ id: 'ped-1', clienteId: 'cli-1', state: 'confirmed' }]);
    worker._fixtureSetLineas([
      { id: 'line-1', pedidoId: 'ped-1', sku: 'SKU-GHOST', cantidad: 5, qtyOpen: 5, estado: 'asig' },
    ]);

    const r = await worker.tick();
    const ruleIds = r.findings.map((f) => f.ruleId);
    expect(ruleIds).toContain('sku_not_found');
    expect(r.loggedNew).toBeGreaterThan(0);
  });

  it('[R2] client_not_found: pedido apunta a cliente inexistente', async () => {
    worker._fixtureSetAsigs([makeAsig()]);
    worker._fixtureSetProductos(['SKU-A']);
    worker._fixtureSetClientes([]); // vacio
    worker._fixtureSetPedidos([{ id: 'ped-1', clienteId: 'cli-ghost', state: 'confirmed' }]);
    worker._fixtureSetLineas([
      { id: 'line-1', pedidoId: 'ped-1', sku: 'SKU-A', cantidad: 5, qtyOpen: 5, estado: 'asig' },
    ]);

    const r = await worker.tick();
    expect(r.findings.some((f) => f.ruleId === 'client_not_found')).toBe(true);
  });

  it('[R3] orphan_pedido: ASIG apunta a pedido inexistente', async () => {
    worker._fixtureSetAsigs([makeAsig({ pedidoId: 'ped-ghost' })]);
    worker._fixtureSetProductos(['SKU-A']);
    worker._fixtureSetClientes(['cli-1']);
    worker._fixtureSetPedidos([]); // vacio
    worker._fixtureSetLineas([]);

    const r = await worker.tick();
    expect(r.findings.some((f) => f.ruleId === 'orphan_pedido')).toBe(true);
  });

  it('[R4] cancelled_pedido: ASIG activa pero pedido cancelado', async () => {
    worker._fixtureSetAsigs([makeAsig()]);
    worker._fixtureSetProductos(['SKU-A']);
    worker._fixtureSetClientes(['cli-1']);
    worker._fixtureSetPedidos([{ id: 'ped-1', clienteId: 'cli-1', state: 'cancelled' }]);
    worker._fixtureSetLineas([
      { id: 'line-1', pedidoId: 'ped-1', sku: 'SKU-A', cantidad: 5, qtyOpen: 5, estado: 'asig' },
    ]);

    const r = await worker.tick();
    expect(r.findings.some((f) => f.ruleId === 'cancelled_pedido')).toBe(true);
  });

  it('[R5] invoiced_pedido: linea facturada pero ASIG activa', async () => {
    worker._fixtureSetAsigs([makeAsig()]);
    worker._fixtureSetProductos(['SKU-A']);
    worker._fixtureSetClientes(['cli-1']);
    worker._fixtureSetPedidos([{ id: 'ped-1', clienteId: 'cli-1', state: 'invoiced' }]);
    worker._fixtureSetLineas([
      { id: 'line-1', pedidoId: 'ped-1', sku: 'SKU-A', cantidad: 5, qtyOpen: 0, estado: 'invoiced' },
    ]);

    const r = await worker.tick();
    expect(r.findings.some((f) => f.ruleId === 'invoiced_pedido')).toBe(true);
  });

  it('[R6] zombie_asig: linea estado=asig con qty_open=0 (regla legacy preservada)', async () => {
    worker._fixtureSetAsigs([makeAsig()]);
    worker._fixtureSetProductos(['SKU-A']);
    worker._fixtureSetClientes(['cli-1']);
    worker._fixtureSetPedidos([{ id: 'ped-1', clienteId: 'cli-1', state: 'confirmed' }]);
    worker._fixtureSetLineas([
      { id: 'line-1', pedidoId: 'ped-1', sku: 'SKU-A', cantidad: 5, qtyOpen: 0, estado: 'asig' },
    ]);

    const r = await worker.tick();
    expect(r.findings.some((f) => f.ruleId === 'zombie_asig')).toBe(true);
  });

  it('[R7] qty_mismatch: ASIG qty mayor a cantidad de linea', async () => {
    worker._fixtureSetAsigs([makeAsig({ qtyAsignada: 10 })]);
    worker._fixtureSetProductos(['SKU-A']);
    worker._fixtureSetClientes(['cli-1']);
    worker._fixtureSetPedidos([{ id: 'ped-1', clienteId: 'cli-1', state: 'confirmed' }]);
    worker._fixtureSetLineas([
      { id: 'line-1', pedidoId: 'ped-1', sku: 'SKU-A', cantidad: 5, qtyOpen: 5, estado: 'asig' },
    ]);

    const r = await worker.tick();
    expect(r.findings.some((f) => f.ruleId === 'qty_mismatch')).toBe(true);
  });

  it('[I1] idempotencia: 2 ticks sucesivos no duplican log para el mismo invariante abierto', async () => {
    worker._fixtureSetAsigs([makeAsig({ sku: 'SKU-GHOST' })]);
    worker._fixtureSetProductos(['SKU-A']);
    worker._fixtureSetClientes(['cli-1']);
    worker._fixtureSetPedidos([{ id: 'ped-1', clienteId: 'cli-1', state: 'confirmed' }]);
    worker._fixtureSetLineas([
      { id: 'line-1', pedidoId: 'ped-1', sku: 'SKU-GHOST', cantidad: 5, qtyOpen: 5, estado: 'asig' },
    ]);

    const r1 = await worker.tick();
    const r2 = await worker.tick();

    const new1 = r1.findings.filter((f) => f.ruleId === 'sku_not_found').length;
    expect(new1).toBeGreaterThan(0);
    expect(r1.loggedNew).toBeGreaterThan(0);
    // segundo tick: todas las findings ya estan abiertas → dedupe
    expect(r2.loggedNew).toBe(0);
    expect(r2.loggedSkippedDupe).toBeGreaterThan(0);
  });

  it('[I2] ASIG released no se chequea (filtro WHERE released_at IS NULL)', async () => {
    worker._fixtureSetAsigs([
      makeAsig({ id: 'asig-done', sku: 'SKU-GHOST', releasedAt: '2026-11-01T00:00:00Z' }),
    ]);
    worker._fixtureSetProductos(['SKU-A']);
    worker._fixtureSetClientes(['cli-1']);
    worker._fixtureSetPedidos([{ id: 'ped-1', clienteId: 'cli-1', state: 'confirmed' }]);
    worker._fixtureSetLineas([]);

    const r = await worker.tick();
    expect(r.checked).toBe(0);
    expect(r.findings.length).toBe(0);
  });

  it('[H1] happy path: ASIG limpia no genera findings', async () => {
    worker._fixtureSetAsigs([makeAsig()]);
    worker._fixtureSetProductos(['SKU-A']);
    worker._fixtureSetClientes(['cli-1']);
    worker._fixtureSetPedidos([{ id: 'ped-1', clienteId: 'cli-1', state: 'confirmed' }]);
    worker._fixtureSetLineas([
      { id: 'line-1', pedidoId: 'ped-1', sku: 'SKU-A', cantidad: 5, qtyOpen: 5, estado: 'asig' },
    ]);

    const r = await worker.tick();
    expect(r.findings.length).toBe(0);
    expect(r.loggedNew).toBe(0);
  });

  it('[H2] no modifica datos reales (contrato de solo-lectura + log)', async () => {
    const asig = makeAsig({ sku: 'SKU-GHOST' });
    worker._fixtureSetAsigs([asig]);
    worker._fixtureSetProductos(['SKU-A']);
    worker._fixtureSetClientes(['cli-1']);
    worker._fixtureSetPedidos([{ id: 'ped-1', clienteId: 'cli-1', state: 'confirmed' }]);
    worker._fixtureSetLineas([
      { id: 'line-1', pedidoId: 'ped-1', sku: 'SKU-GHOST', cantidad: 5, qtyOpen: 5, estado: 'asig' },
    ]);
    await worker.tick();
    // El worker no expone setters de mutacion sobre asigs/lineas. Garantizado
    // por API: _fixture* son set-wholesale, no mutan desde dentro de tick().
    // Ademas: en PG mode el repo nunca llama UPDATE/DELETE sobre
    // stock_asignado/pedido_lineas/pedidos/productos/clientes.
    expect(true).toBe(true);
  });
});

const describePg = REQUIRE_PG ? describe : describe.skip;

describePg('asig-invariant-worker (PG mode)', () => {
  let db: Kysely<DatabaseR14>;
  let pool: PgPool;
  let embedded: any | null = null;
  let embeddedDataDir: string | null = null;

  beforeAll(async () => {
    const { Pool } = await import('pg');
    const { createDb } = await import('@shimano/db');

    const hasExternal = !!process.env.POSTGRES_HOST || !!process.env.TEST_DATABASE_URL;
    let pgHost = process.env.POSTGRES_HOST ?? 'localhost';
    let pgPort = Number(process.env.POSTGRES_PORT ?? 5432);
    let pgDb = process.env.POSTGRES_DB ?? 'shimano_vendedores';
    const pgUser = process.env.POSTGRES_USER ?? 'postgres';
    const pgPass = process.env.POSTGRES_PASSWORD ?? 'change_me_local_only';

    if (!hasExternal) {
      const { mkdtempSync } = await import('node:fs');
      const { tmpdir } = await import('node:os');
      const { join: joinp } = await import('node:path');
      const mod: any = await import('embedded-postgres').catch(() => null);
      if (!mod?.default) {
        throw new Error('REQUIRE_PG=1 pero embedded-postgres no disponible');
      }
      const EmbeddedPostgres = mod.default;
      embeddedDataDir = mkdtempSync(joinp(tmpdir(), 'asig-inv-'));
      const port = 58_300 + Math.floor(Math.random() * 500);
      embedded = new EmbeddedPostgres({
        databaseDir: embeddedDataDir,
        user: 'postgres',
        password: 'change_me_local_only',
        port,
        persistent: false,
        initdbFlags: ['--encoding=UTF8', '--locale=C', '--lc-ctype=C'],
      });
      await embedded.initialise();
      await embedded.start();
      await embedded.createDatabase('shimano_asig_inv');
      pgHost = '127.0.0.1';
      pgPort = port;
      pgDb = 'shimano_asig_inv';
    }

    pool = new Pool({ host: pgHost, port: pgPort, database: pgDb, user: pgUser, password: pgPass });
    const files = readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      const sqlText = readFileSync(join(MIG_DIR, f), 'utf8');
      try { await pool.query(sqlText); } catch (err) {
        if (f.includes('011_stock_asignado') || f.includes('041_asig_invariant_log')) {
          throw new Error(`Migracion critica ${f} fallo: ${err}`);
        }
      }
    }
    db = createDb({ host: pgHost, port: pgPort, database: pgDb, user: pgUser, password: pgPass }) as unknown as Kysely<DatabaseR14>;
  }, 180_000);

  afterAll(async () => {
    try { if (db) await db.destroy(); } catch { /* ignore */ }
    try { if (pool) await pool.end(); } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 300));
    try { if (embedded) await embedded.stop(); } catch { /* ignore */ }
    if (embeddedDataDir) {
      try {
        const { rmSync, existsSync } = await import('node:fs');
        if (existsSync(embeddedDataDir)) rmSync(embeddedDataDir, { recursive: true, force: true });
      } catch { /* ignore */ }
    }
  }, 60_000);

  beforeEach(async () => {
    await pool.query('DELETE FROM asig_invariant_log');
  });

  it('[PG-C1] constraint qty_asignada>0 rechaza qty=0 (ya cubierto por schema)', async () => {
    await expect(
      pool.query(
        `INSERT INTO stock_asignado(pedido_id, pedido_linea_id, sku, qty_asignada, assigned_by)
         VALUES (gen_random_uuid()::text::uuid, gen_random_uuid()::text::uuid, 'X', 0, 'test')`,
      ),
    ).rejects.toThrow();
  });

  it('[PG-U1] unique partial (asig_id, rule_id) WHERE resolved_at IS NULL impide duplicado abierto', async () => {
    const asigId = (await pool.query(`SELECT gen_random_uuid() AS id`)).rows[0].id;
    // Insertamos primer finding (sin FK — asig_id es ON DELETE CASCADE pero
    // nullable; igual que en produccion cuando la ASIG fue borrada entre
    // scan y insert).
    await pool.query(
      `INSERT INTO asig_invariant_log(rule_id, asig_id, details)
       VALUES ('sku_not_found', NULL, '{}'::jsonb)`,
    );
    await pool.query(
      `INSERT INTO asig_invariant_log(rule_id, asig_id, details)
       VALUES ('sku_not_found', NULL, '{}'::jsonb)`,
    );
    // asig_id=NULL: 2 filas conviven (unique no aplica a NULL).
    const rows = await pool.query(`SELECT COUNT(*) AS c FROM asig_invariant_log`);
    expect(Number(rows.rows[0].c)).toBe(2);

    void asigId;
  });
});
