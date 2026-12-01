/**
 * R18 §7 — lock comun por dominio.
 *
 * Problema R17: pg_try_advisory_lock(hashtext(run_id)) usaba run_id
 *   como key -> 2 corridas con run_ids distintos adquirian locks
 *   DIFERENTES y no se bloqueaban.
 *
 * Solucion R18: key constante por dominio ('f8-migration').
 *   -> Proceso 1 (runId A) adquiere.
 *   -> Proceso 2 (runId B) intenta -> BLOCKED.
 *   -> Proceso 1 termina -> libera.
 *   -> Proceso 2 adquiere.
 *
 * Nota: pg_advisory_lock es SESSION-scoped; la implementacion R18
 * mantiene un PoolClient dedicado por run hasta que se llame al
 * release. Si el client muere (pool conn lost), el lock se libera
 * automaticamente al cerrar la sesion.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import EmbeddedPostgres from 'embedded-postgres';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, rmSync, mkdtempSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

import {
  tryAcquireRunLockHandle,
  releaseRunLockHandle,
  tryAcquireRunLock,
  releaseRunLock,
} from '../src/pg-writer.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', '..', 'migrations');

let pg: EmbeddedPostgres | null = null;
let pool: Pool | null = null;
let dataDir: string | null = null;
let pgReady = false;
const port = 56_000 + Math.floor(Math.random() * 500);

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'f8-lock-common-'));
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
    await pg.createDatabase('f8_lock_test');

    pool = new Pool({
      host: '127.0.0.1',
      port,
      database: 'f8_lock_test',
      user: 'postgres',
      password: 'change_me_local_only',
      max: 8,
    });

    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
      await pool.query(sql);
    }
    pgReady = true;
  } catch (err) {
    console.warn('[pg-lock-common] EmbeddedPostgres no arranco; tests skipeados:', err);
    pgReady = false;
  }
}, 180_000);

afterAll(async () => {
  try { if (pool) await pool.end(); } catch { /* ignore */ }
  try { if (pg) await pg.stop(); } catch { /* ignore */ }
  if (dataDir && existsSync(dataDir)) {
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}, 60_000);

describe('R18 §7 advisory lock comun por dominio', () => {
  it('corridas con run_ids DIFERENTES compiten por el mismo lock', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }

    const runA = randomUUID();
    const runB = randomUUID();

    // Proceso 1 (runA) adquiere.
    const handleA = await tryAcquireRunLockHandle(pool, runA);
    expect(handleA).not.toBeNull();

    // Proceso 2 (runB) intenta: debe fallar porque la key es la misma
    // (hashtext('f8-migration')), aunque runA != runB.
    const handleB1 = await tryAcquireRunLockHandle(pool, runB);
    expect(handleB1).toBeNull();

    // Proceso 1 libera.
    await releaseRunLockHandle(handleA!);

    // Proceso 2 ahora SI adquiere.
    const handleB2 = await tryAcquireRunLockHandle(pool, runB);
    expect(handleB2).not.toBeNull();
    await releaseRunLockHandle(handleB2!);
  });

  it('API legacy tryAcquireRunLock usa el lock de dominio', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }

    const runA = randomUUID();
    const runB = randomUUID();

    const okA = await tryAcquireRunLock(pool, runA);
    expect(okA).toBe(true);

    const okB = await tryAcquireRunLock(pool, runB);
    expect(okB).toBe(false); // BLOCKED por runA aunque runB tenga otro id.

    await releaseRunLock(pool, runA);

    const okB2 = await tryAcquireRunLock(pool, runB);
    expect(okB2).toBe(true);
    await releaseRunLock(pool, runB);
  });

  it('release sin acquire previo es idempotente (no-op)', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId = randomUUID();
    // No lanza aunque nunca se adquirio.
    await expect(releaseRunLock(pool, runId)).resolves.not.toThrow();
  });

  it('mismo proceso: segunda acquire sobre el mismo runId falla (lock ya tomado)', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId = randomUUID();
    const h1 = await tryAcquireRunLockHandle(pool, runId);
    expect(h1).not.toBeNull();
    const h2 = await tryAcquireRunLockHandle(pool, runId);
    expect(h2).toBeNull();
    await releaseRunLockHandle(h1!);
  });

  it('cleanup auto-libera si el client muere sin release explicito', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runA = randomUUID();
    const runB = randomUUID();

    const handleA = await tryAcquireRunLockHandle(pool, runA);
    expect(handleA).not.toBeNull();

    // Simula "perdida de conexion": release directo del client al pool
    // sin ejecutar pg_advisory_unlock.
    handleA!.client.release();
    handleA!.released = true;

    // El lock debe liberarse automaticamente al cerrar la sesion PG.
    // Esto puede tomar un tick. pg-pool recrea la conexion asi que probamos.
    // Intento: debe poder adquirir nuevamente con otro run.
    // Nota: embedded-postgres puede tardar en reconocer la session muerta.
    // Confirmamos que el pool puede re-entregar y el lock se libera eventualmente.
    let okB: boolean = false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const h = await tryAcquireRunLockHandle(pool, runB);
      if (h) {
        okB = true;
        await releaseRunLockHandle(h);
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(okB).toBe(true);
  });
});
