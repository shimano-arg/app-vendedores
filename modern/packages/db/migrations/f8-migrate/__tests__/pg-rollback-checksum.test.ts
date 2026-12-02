/**
 * R21 Frente B §7 — optimistic lock por checksum.
 *
 * El rollback R20 §10 basaba la deteccion de modificaciones comerciales
 * en la ventana temporal `commercialModToleranceMs` (default 2000 ms).
 * Problemas:
 *   - Una op comercial dentro de la ventana de 2 s se asume F8 y la
 *     fila se pisa al rollback.
 *   - Tablas sin `updated_at` (ej. forecast_point) no son protegibles
 *     por el check temporal: el rollback no puede detectar escrituras
 *     directas y las reescribe/elimina.
 *
 * Solucion R21 §7: migration_before_images.row_checksum almacena
 * sha256(JSON canonico del row PRE-write). El rollback computa el
 * checksum actual de la fila destino y lo compara: mismatch -> SKIP
 * + quarantine, independiente de timestamps.
 *
 * Casos cubiertos (brief R21 §7):
 *   1. Modificacion comercial intra-tolerancia (<=2s): checksum != ->
 *      SKIP + quarantine (R20 §10 timestamp solo NO lo atraparia).
 *   2. Tabla sin updated_at (forecast_point): checksum detecta
 *      modificacion que timestamp no puede.
 *   3. DELETE post before-image: current_row no existe; no re-inserta.
 *   4. Multiples UPSERT intra-run: primera before-image preservada
 *      (idempotente, ON CONFLICT DO NOTHING).
 *   5. Rollback concurrente (2 workers): advisory lock exclusivo
 *      impide ejecucion paralela sobre el mismo run.
 *
 * Boot: EmbeddedPostgres (igual pattern que pg-rollback-safe).
 * Skipea si no arranca (sin fallos espurios).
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
  rollbackByRunIdSafe,
  upsertClientes,
  upsertVendedores,
  upsertForecastRuns,
  upsertForecastSubfamilias,
  upsertForecastPoints,
  tryAcquireRunLockHandle,
  releaseRunLockHandle,
} from '../src/pg-writer.js';
import { computeRowChecksum, canonicalJsonForChecksum } from '../src/f8/before-images-writer.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', '..', 'migrations');

let pg: EmbeddedPostgres | null = null;
let pool: Pool | null = null;
let dataDir: string | null = null;
let pgReady = false;
const port = 56_800 + Math.floor(Math.random() * 500);

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'f8-checksum-'));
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
    await pg.createDatabase('f8_rollback_checksum');

    pool = new Pool({
      host: '127.0.0.1',
      port,
      database: 'f8_rollback_checksum',
      user: 'postgres',
      password: 'change_me_local_only',
      max: 4,
    });

    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
      await pool.query(sql);
    }
    pgReady = true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[pg-rollback-checksum] PG no arranco:', err);
    pgReady = false;
  }
}, 180_000);

afterAll(async () => {
  try { if (pool) await pool.end(); } catch { /* ignore */ }
  await new Promise((resolve) => setTimeout(resolve, 300));
  try { if (pg) await pg.stop(); } catch { /* ignore */ }
  if (dataDir && existsSync(dataDir)) {
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}, 60_000);

describe('R21 §7 — checksum helpers (unit)', () => {
  it('canonicalJson ordena keys alfabeticamente y es deterministico', () => {
    const a = canonicalJsonForChecksum({ b: 1, a: 2, c: { z: 9, y: 8 } });
    const b = canonicalJsonForChecksum({ c: { y: 8, z: 9 }, a: 2, b: 1 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":2,"b":1,"c":{"y":8,"z":9}}');
  });

  it('computeRowChecksum para null = null, para rows distintas = checksums distintos', () => {
    expect(computeRowChecksum(null)).toBeNull();
    expect(computeRowChecksum(undefined)).toBeNull();
    const c1 = computeRowChecksum({ id: 'X', value: 1 });
    const c2 = computeRowChecksum({ id: 'X', value: 2 });
    expect(c1).toHaveLength(64); // sha256 hex
    expect(c2).toHaveLength(64);
    expect(c1).not.toBe(c2);
  });

  it('computeRowChecksum ignora orden de keys (determinismo cross-order)', () => {
    const c1 = computeRowChecksum({ a: 1, b: 2, c: 'hi' });
    const c2 = computeRowChecksum({ c: 'hi', a: 1, b: 2 });
    expect(c1).toBe(c2);
  });

  it('computeRowChecksum normaliza Date/BigInt sin explotar', () => {
    const d = new Date('2026-12-01T12:00:00.000Z');
    const c1 = computeRowChecksum({ ts: d, n: 1n });
    const c2 = computeRowChecksum({ ts: '2026-12-01T12:00:00.000Z', n: '1' });
    expect(c1).toBe(c2);
  });
});

describe('R21 §7 — rollback con checksum optimistic lock (PG)', () => {
  it('Caso 1: mod comercial intra-tolerancia (<2s) -> checksum != -> SKIP + quarantine', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const preRunId = randomUUID();
    const migRunId = randomUUID();

    await upsertVendedores(pool, [
      { id: 'VEND-R21-1', nombre: 'V', email: null, zona: null, activo: true },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R21-1', card_code: 'CC-R21-1', razon_social: 'ORIG', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R21-1' },
    ], preRunId);

    // Migracion F8.
    await upsertClientes(pool, [
      { id: 'CLI-R21-1', card_code: 'CC-R21-1', razon_social: 'F8_WROTE', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R21-1' },
    ], migRunId);

    // Op comercial INMEDIATA (sin esperar). Si solo tuvieramos check timestamp
    // con tolerancia 2000ms, la op comercial pasaria desapercibida y la fila
    // se pisaria al rollback. R21 §7: el checksum detecta la modificacion.
    await pool.query(
      `UPDATE clientes SET razon_social = 'COMMERCIAL_INTRA_2S' WHERE id = 'CLI-R21-1'`,
    );

    const res = await rollbackByRunIdSafe(pool, {
      runId: migRunId,
      // Tolerancia alta a proposito: aislar efecto del checksum.
      commercialModToleranceMs: 60_000,
    });

    // La fila comercial debe quedar intacta (checksum atrapo la mod).
    const { rows } = await pool.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = 'CLI-R21-1'`,
    );
    expect(rows[0]?.razon_social).toBe('COMMERCIAL_INTRA_2S');
    expect(res.quarantineCount).toBeGreaterThanOrEqual(1);

    const { rows: qRows } = await pool.query<{ reason_code: string; reason_detail: string }>(
      `SELECT reason_code, reason_detail FROM migration_quarantine
        WHERE run_id = $1::uuid AND entity = 'clientes'`,
      [migRunId],
    );
    expect(qRows.length).toBeGreaterThanOrEqual(1);
    expect(qRows.some((r) =>
      r.reason_detail.includes('checksum_mismatch') ||
      r.reason_detail.includes('modified_post_capture'),
    )).toBe(true);
    // Al menos uno debe provenir del checksum (no timestamp) porque la mod
    // fue inmediata e intra-tolerancia.
    expect(qRows.some((r) => r.reason_detail.includes('checksum_mismatch'))).toBe(true);
  });

  it('Caso 2: tabla sin updated_at (forecast_point) -> checksum detecta mod', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const migRunId = randomUUID();

    // Setup minimo forecast chain.
    await upsertForecastRuns(pool, [
      {
        version_id: 'VER-R21-2',
        approach: 'baseline' as const,
        generated_at: new Date('2026-12-01'),
        is_current: false,
        wape_median: 0.3,
        n_subfamilias: 1,
        n_wape_lt_03: 0,
        n_wape_lt_05: 1,
        legacy_firestore_id: null,
        source_updated_at: null,
      },
    ], migRunId);

    await upsertForecastSubfamilias(pool, [
      {
        version_id: 'VER-R21-2',
        subfamilia_slug: 'reeles-pesca',
        subfamilia: 'Reeles Pesca',
        wape: 0.25,
        bias: 0.01,
        mae: 10,
        n_obs: 36,
        horizon: 6,
        backtest_h: 3,
        backtest_windows: 4,
        approach: 'baseline' as const,
      },
    ], migRunId);

    // Precarga initial estado (requiere 2-step: primero un estado 'original'
    // vamos a sobreescribir y capturamos before-image del write F8).
    await upsertForecastPoints(pool, [
      {
        version_id: 'VER-R21-2',
        subfamilia_slug: 'reeles-pesca',
        ds: new Date('2027-01-01'),
        h: 1,
        y_hat: 100,
        pi_lo: 80,
        pi_hi: 120,
        model: 'arima',
        alpha: 0.5,
      },
    ], migRunId);

    // Verifica que la tabla NO tenga updated_at (precondicion del test).
    const { rows: hasUa } = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_name = 'forecast_point' AND column_name = 'updated_at'
       ) AS exists`,
    );
    expect(hasUa[0]?.exists).toBe(false);

    // Segunda escritura F8 (misma clave) para que haya una before-image
    // con before_state no-null y row_checksum capturado del PRE-estado.
    await upsertForecastPoints(pool, [
      {
        version_id: 'VER-R21-2',
        subfamilia_slug: 'reeles-pesca',
        ds: new Date('2027-01-01'),
        h: 1,
        y_hat: 200, // F8 cambia el valor.
        pi_lo: 150,
        pi_hi: 250,
        model: 'arima',
        alpha: 0.5,
      },
    ], migRunId);

    // Op comercial inmediata modifica forecast_point: sin updated_at, la
    // unica forma de detectar esto es por checksum.
    await pool.query(
      `UPDATE forecast_point SET y_hat = 999 WHERE version_id = 'VER-R21-2'
         AND subfamilia_slug = 'reeles-pesca' AND ds = '2027-01-01'`,
    );

    const res = await rollbackByRunIdSafe(pool, {
      runId: migRunId,
      commercialModToleranceMs: 60_000, // alta: sin updated_at, timestamp no ayuda.
    });

    // La fila con y_hat=999 debe sobrevivir al rollback.
    const { rows } = await pool.query<{ y_hat: number }>(
      `SELECT y_hat FROM forecast_point
        WHERE version_id = 'VER-R21-2' AND subfamilia_slug = 'reeles-pesca'
          AND ds = '2027-01-01'`,
    );
    expect(rows[0]?.y_hat).toBe(999);

    const { rows: qRows } = await pool.query<{ reason_detail: string }>(
      `SELECT reason_detail FROM migration_quarantine
        WHERE run_id = $1::uuid AND entity = 'forecast_point'`,
      [migRunId],
    );
    expect(qRows.length).toBeGreaterThanOrEqual(1);
    expect(qRows[0]?.reason_detail).toContain('checksum_mismatch');
  });

  it('Caso 3: DELETE post before-image -> no re-inserta, rollback OK', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const preRunId = randomUUID();
    const migRunId = randomUUID();

    await upsertVendedores(pool, [
      { id: 'VEND-R21-3', nombre: 'V', email: null, zona: null, activo: true },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R21-3', card_code: 'CC-R21-3', razon_social: 'ORIG', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R21-3' },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R21-3', card_code: 'CC-R21-3', razon_social: 'MIGRATED', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R21-3' },
    ], migRunId);

    // Fila deleted entre migracion y rollback.
    await pool.query(`DELETE FROM clientes WHERE id = 'CLI-R21-3'`);

    const res = await rollbackByRunIdSafe(pool, {
      runId: migRunId,
      commercialModToleranceMs: 10,
    });

    // Fila sigue sin existir (R20 caso C): no reinsertamos.
    const { rows } = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int n FROM clientes WHERE id = 'CLI-R21-3'`,
    );
    expect(rows[0]?.n).toBe(0);
    // No crashea.
    expect(res).toBeDefined();
  });

  it('Caso 4: multiples UPSERT intra-run -> primer before-image preservada', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const preRunId = randomUUID();
    const migRunId = randomUUID();

    await upsertVendedores(pool, [
      { id: 'VEND-R21-4', nombre: 'V', email: null, zona: null, activo: true },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R21-4', card_code: 'CC-R21-4', razon_social: 'ORIGINAL', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R21-4' },
    ], preRunId);

    // Tres upserts consecutivos dentro del mismo run.
    for (const name of ['INTERMEDIATE_1', 'INTERMEDIATE_2', 'FINAL_F8']) {
      await upsertClientes(pool, [
        { id: 'CLI-R21-4', card_code: 'CC-R21-4', razon_social: name, cuit: null,
          provincia: null, localidad: null, vendedor_id: 'VEND-R21-4' },
      ], migRunId);
    }

    // Verifica que solo haya UNA before-image para este (run_id, pk) —
    // UNIQUE + ON CONFLICT DO NOTHING garantizan preservar la primera,
    // que es el estado PRE-primer-update ('ORIGINAL').
    const { rows: bi } = await pool.query<{
      operation: string; before_state: Record<string, unknown> | null;
    }>(
      `SELECT operation, before_state FROM migration_before_images
        WHERE run_id = $1::uuid AND table_name = 'clientes'
          AND pk_json::text = '{"id":"CLI-R21-4"}'`,
      [migRunId],
    );
    expect(bi.length).toBe(1);
    expect(bi[0]?.operation).toBe('update');
    expect((bi[0]?.before_state as any)?.razon_social).toBe('ORIGINAL');

    // Rollback restaura al estado PRE-primer-update.
    const res = await rollbackByRunIdSafe(pool, {
      runId: migRunId,
      commercialModToleranceMs: 10,
    });
    const { rows } = await pool.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = 'CLI-R21-4'`,
    );
    expect(rows[0]?.razon_social).toBe('ORIGINAL');
    expect(res.counts['clientes']).toBeGreaterThanOrEqual(1);
  });

  it('Caso 5: rollback concurrente (2 workers) -> advisory lock exclusivo', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const preRunId = randomUUID();
    const migRunId = randomUUID();

    await upsertVendedores(pool, [
      { id: 'VEND-R21-5', nombre: 'V', email: null, zona: null, activo: true },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R21-5', card_code: 'CC-R21-5', razon_social: 'ORIG', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R21-5' },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R21-5', card_code: 'CC-R21-5', razon_social: 'MIGRATED', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R21-5' },
    ], migRunId);

    // Worker A agarra el lock primero.
    const handle = await tryAcquireRunLockHandle(pool, migRunId);
    expect(handle).not.toBeNull();

    // Worker B intenta agarrar el mismo lock -> debe fallar (false/null).
    const handleBHandle = await tryAcquireRunLockHandle(pool, migRunId);
    expect(handleBHandle).toBeNull();

    // Worker A hace el rollback mientras tiene el lock. No pasamos
    // domainLockKey al rollback aqui para evitar que el check al cierre
    // tome el mismo lock (que esta tomado por el handle).
    const res = await rollbackByRunIdSafe(pool, {
      runId: migRunId,
      commercialModToleranceMs: 10,
    });
    expect(res.counts['clientes']).toBeGreaterThanOrEqual(1);

    // Libera el lock de A.
    if (handle) await releaseRunLockHandle(handle);

    // Ahora otro worker puede agarrarlo.
    const handleC = await tryAcquireRunLockHandle(pool, migRunId);
    expect(handleC).not.toBeNull();
    if (handleC) await releaseRunLockHandle(handleC);
  });

  it('Verifica row_checksum columna presente (migracion 037 aplicada)', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const { rows } = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_name = 'migration_before_images' AND column_name = 'row_checksum'
       ) AS exists`,
    );
    expect(rows[0]?.exists).toBe(true);
  });

  it('Verifica que row_checksum se popula al capturar before-image (operation=update)', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const preRunId = randomUUID();
    const migRunId = randomUUID();

    await upsertVendedores(pool, [
      { id: 'VEND-R21-CHK', nombre: 'V', email: null, zona: null, activo: true },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R21-CHK', card_code: 'CC-R21-CHK', razon_social: 'X', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R21-CHK' },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R21-CHK', card_code: 'CC-R21-CHK', razon_social: 'Y', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R21-CHK' },
    ], migRunId);

    const { rows } = await pool.query<{ operation: string; row_checksum: string | null }>(
      `SELECT operation, row_checksum FROM migration_before_images
        WHERE run_id = $1::uuid AND table_name = 'clientes'
          AND pk_json::text = '{"id":"CLI-R21-CHK"}'`,
      [migRunId],
    );
    expect(rows[0]?.operation).toBe('update');
    expect(rows[0]?.row_checksum).toBeTruthy();
    expect(rows[0]?.row_checksum).toHaveLength(64);
  });
});
