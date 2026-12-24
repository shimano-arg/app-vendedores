/**
 * Integration tests contra PG real (embedded-postgres) con migraciones
 * aplicadas. Cubre F.3 UPSERT idempotente, F.4 trigger antiguo rechazado,
 * F.5 resume, F.6 rollback, F.7 advisory lock, F.8 reconciliacion,
 * F.10 target_altas trigger no-dup.
 *
 * Boot: EmbeddedPostgres en puerto aleatorio por test (evita colision con
 * `pnpm pg:start` de dev local). Shutdown deterministico en afterAll.
 *
 * El test se SKIPEA si EmbeddedPostgres no arranca en 60s (CI constrained);
 * en ese caso los tests unitarios siguen cubriendo logica pura.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import EmbeddedPostgres from 'embedded-postgres';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

import { runOrchestrator } from '../src/f8-migrate.js';
import { parseArgs } from '../src/config.js';
import { createStdoutLogger } from '../src/logger.js';
import {
  flushQuarantine,
  rollbackByRunId,
  reconcileCounts,
  tryAcquireRunLock,
  releaseRunLock,
  upsertClientes,
  upsertVendedores,
} from '../src/pg-writer.js';
import { teardownEmbeddedPg } from './embedded-pg-teardown.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', '..', 'migrations');

let pg: EmbeddedPostgres | null = null;
let pool: Pool | null = null;
let dataDir: string | null = null;
let pgReady = false;
const port = 55_000 + Math.floor(Math.random() * 1000);

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'f8-pg-test-'));
  try {
    pg = new EmbeddedPostgres({
      databaseDir: dataDir,
      user: 'postgres',
      password: 'change_me_local_only',
      port,
      persistent: false,
      initdbFlags: ['--encoding=UTF8', '--locale=C', '--lc-ctype=C'],
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('shimano_f8_test');

    pool = new Pool({
      host: '127.0.0.1',
      port,
      database: 'shimano_f8_test',
      user: 'postgres',
      password: 'change_me_local_only',
      max: 4,
    });

    // Apply migrations in order.
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
      await pool.query(sql);
    }
    pgReady = true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[pg-end-to-end] EmbeddedPostgres no arranco; tests PG se skippean:', err);
    pgReady = false;
  }
}, 180_000);

afterAll(async () => {
  // R22 Frente D: teardown unificado (reemplaza secuencia inline R18 §3).
  // Secuencia: pool.end() -> settle(500ms) -> pg.stop() -> rmSync datadir.
  // Elimina flakes 57P01 "terminating connection due to administrator command".
  await teardownEmbeddedPg({ pool, pg, dataDir });
}, 60_000);

describe('F8 end-to-end contra PG real', () => {
  it('F.3 UPSERT idempotente: 2do run con mismos datos no crea duplicados', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId1 = randomUUID();
    const runId2 = randomUUID();

    await upsertVendedores(pool, [
      { id: 'VEND-SIM-A', nombre: 'A', email: null, zona: null, activo: true },
    ], runId1);
    await upsertClientes(pool, [
      {
        id: 'CLI-A', card_code: 'CC-A', razon_social: 'A', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-SIM-A',
      },
    ], runId1);

    // Mismo input, run distinto: UPDATE in-place, no INSERT.
    await upsertClientes(pool, [
      {
        id: 'CLI-A', card_code: 'CC-A', razon_social: 'A', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-SIM-A',
      },
    ], runId2);

    const { rows } = await pool.query<{ c: number }>(
      "SELECT COUNT(*)::int c FROM clientes WHERE id = 'CLI-A'",
    );
    expect(rows[0]!.c).toBe(1);

    // La fila final debe tener f8_run_id=runId2 (ultimo UPSERT gana).
    const { rows: fr } = await pool.query<{ f8_run_id: string }>(
      "SELECT f8_run_id FROM clientes WHERE id = 'CLI-A'",
    );
    expect(fr[0]!.f8_run_id).toBe(runId2);
  });

  it('F.4 trigger rechaza UPDATE si new.source_updated_at < existing', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId = randomUUID();
    // Insert buyer stats con updated_at reciente.
    await pool.query(
      `INSERT INTO clientes (id, card_code, razon_social, vendedor_id, f8_run_id)
       VALUES ('CLI-OLD', 'CC-OLD', 'Old', NULL, $1::uuid)
       ON CONFLICT (id) DO NOTHING`,
      [runId],
    );
    const now = '2026-11-28T06:00:00Z';
    await pool.query(
      `INSERT INTO client_buyer_stats (card_code, card_name, source_updated_at, f8_run_id)
       VALUES ('CC-OLD', 'Old', $1::timestamptz, $2::uuid)
       ON CONFLICT (card_code) DO UPDATE SET source_updated_at = EXCLUDED.source_updated_at`,
      [now, runId],
    );
    // Intento con source_updated_at mas viejo -> rechazado por trigger.
    const old = '2026-11-01T00:00:00Z';
    await expect(
      pool.query(
        `UPDATE client_buyer_stats SET source_updated_at = $1::timestamptz WHERE card_code = 'CC-OLD'`,
        [old],
      ),
    ).rejects.toThrow(/event too old|check_violation|F8 event too old/i);
  });

  it('F.7 advisory lock bloquea 2da corrida con mismo run_id', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId = randomUUID();
    const ok1 = await tryAcquireRunLock(pool, runId);
    expect(ok1).toBe(true);
    // 2da sesion (mismo pool, pero advisory_lock es por session; usar un pool distinto).
    const pool2 = new Pool({
      host: '127.0.0.1', port, database: 'shimano_f8_test',
      user: 'postgres', password: 'change_me_local_only', max: 1,
    });
    try {
      const ok2 = await tryAcquireRunLock(pool2, runId);
      expect(ok2).toBe(false);
    } finally {
      await pool2.end();
    }
    await releaseRunLock(pool, runId);
  });

  it('F.6 rollbackByRunId elimina filas insertadas en ese run', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId = randomUUID();
    await upsertVendedores(pool, [
      { id: 'VEND-RB-1', nombre: 'rb', email: null, zona: null, activo: true },
    ], runId);
    const { rows: before } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM vendedores WHERE f8_run_id = $1::uuid`, [runId],
    );
    expect(before[0]!.c).toBe(1);
    const deleted = await rollbackByRunId(pool, runId);
    expect(deleted.vendedores).toBeGreaterThanOrEqual(1);
    const { rows: after } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM vendedores WHERE f8_run_id = $1::uuid`, [runId],
    );
    expect(after[0]!.c).toBe(0);
  });

  it('F.10 target_altas trigger rechaza alta_ids duplicadas', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId = randomUUID();
    await upsertVendedores(pool, [
      { id: 'VEND-TA-1', nombre: 'TA', email: null, zona: null, activo: true },
    ], runId);
    await expect(
      pool.query(
        `INSERT INTO target_altas (vendedor_id, year, month, alta_ids, f8_run_id)
         VALUES ('VEND-TA-1', 2026, 10, ARRAY['X','X'], $1::uuid)`,
        [runId],
      ),
    ).rejects.toThrow(/alta_ids no admite duplicados|check_violation/i);
  });

  it('F.8 reconcileCounts suma por run_id', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId = randomUUID();
    await upsertVendedores(pool, [
      { id: 'VEND-RC-1', nombre: 'rc1', email: null, zona: null, activo: true },
      { id: 'VEND-RC-2', nombre: 'rc2', email: null, zona: null, activo: true },
    ], runId);
    const counts = await reconcileCounts(pool, runId);
    expect(counts.vendedores).toBe(2);
  });

  it('F.1+F.2 orchestrator end-to-end contra fixtures + PG', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const config = parseArgs([
      '--source=fixtures',
      '--commit',
      `--pg-url=postgres://postgres:change_me_local_only@127.0.0.1:${port}/shimano_f8_test`,
    ]);
    const runId = randomUUID();
    const result = await runOrchestrator({
      config, runId, pool, logger: createStdoutLogger(), completed: new Set(),
    });
    expect(result.exitCode).toBe(0);
    // Deben haber quedado quarantine rows (orphan fixtures).
    const { rows: qr } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM migration_quarantine WHERE run_id = $1::uuid`, [runId],
    );
    expect(qr[0]!.c).toBeGreaterThan(0);
    // Y filas migradas en varias tablas.
    const counts = await reconcileCounts(pool, runId);
    expect(counts.vendedores).toBeGreaterThan(0);
    expect(counts.clientes).toBeGreaterThan(0);
    expect(counts.productos).toBeGreaterThan(0);
  });

  it('F.5 resume: 2do run reusa run_id previo y skipea collections ok', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const config = parseArgs([
      '--source=fixtures',
      '--commit',
      `--pg-url=postgres://postgres:change_me_local_only@127.0.0.1:${port}/shimano_f8_test`,
    ]);
    const runId = randomUUID();
    // Primer run: solo vendedores.
    config.only = ['vendedores'];
    await runOrchestrator({
      config, runId, pool, logger: createStdoutLogger(), completed: new Set(),
    });
    // Segundo run con resume: completed debe incluir vendedores, por lo que SE SKIPPEA.
    const completed = new Set(['vendedores']);
    const result = await runOrchestrator({
      config: { ...config, only: ['vendedores', 'clientes'], resumeRunId: runId },
      runId, pool, logger: createStdoutLogger(), completed,
    });
    expect(result.exitCode).toBe(0);
    // vendedores no se re-migro: el checksum no esta en el result (fue skippeado).
    expect(result.checksums.vendedores).toBeUndefined();
    expect(result.checksums.clientes).toBeDefined();
  });

  it('flushQuarantine inserta filas en migration_quarantine', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId = randomUUID();
    await flushQuarantine(pool, [
      {
        runId,
        sourceSystem: 'fixtures',
        entity: 'test_entity',
        sourceDocId: 'DOC-X',
        reasonCode: 'zod_invalid',
        reasonDetail: 'test',
        rawJson: { k: 'v' },
      },
    ]);
    const { rows } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM migration_quarantine WHERE run_id = $1::uuid AND entity = 'test_entity'`,
      [runId],
    );
    expect(rows[0]!.c).toBe(1);
  });
});
