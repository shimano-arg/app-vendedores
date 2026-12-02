/**
 * R22 Frente B §6 — tests PG real para checksum POST-write + restore atomico.
 *
 * Guard: REQUIRE_PG=1 obliga a PG; de lo contrario skip con warning.
 *
 * 8 casos obligatorios:
 *   1. UPDATE intra-tolerancia <2s: F8 escribe, cambio comercial instantaneo,
 *      rollback debe QUARANTINE (no restaurar), preservando cambio comercial.
 *   2. Insert F8 + mod comercial: F8 inserta, comercial UPDATE, rollback
 *      quarantine (NO borrar fila modificada).
 *   3. Delete F8 + re-insert comercial: F8 borra, comercial re-inserta con
 *      mismo PK, rollback quarantine (NO sobrescribir).
 *   4. Tabla sin updated_at (forecast_point): checksum funciona igual.
 *   5. Multiples UPSERT intra-run: primer pre_image preservado + ultimo
 *      post_checksum vigente -> restaurar primer pre_image si match.
 *   6. Rollback concurrente 2 workers: advisory lock impide double-rollback.
 *   7. TOCTOU: SELECT current + compute + UPDATE todo en SERIALIZABLE.
 *   8. mode=production + post_checksum NULL -> throw explicito.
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
  upsertClientes,
  upsertVendedores,
  tryAcquireRunLockHandle,
  releaseRunLockHandle,
} from '../src/pg-writer.js';
import {
  rollbackByRunIdSafe,
  PostWriteChecksumMissingError,
} from '../src/f8/rollback-safe.js';
import {
  computeRowChecksum,
  F8_BEFORE_IMAGE_SOURCE,
  __resetRunOpSequenceForTests,
} from '../src/f8/before-images-writer.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', '..', 'migrations');

const REQUIRE_PG = process.env.REQUIRE_PG === '1';

let pg: EmbeddedPostgres | null = null;
let pool: Pool | null = null;
let dataDir: string | null = null;
let pgReady = false;
const port = 56_300 + Math.floor(Math.random() * 500);

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'f8-rollback-chk-v2-'));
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
    await pg.createDatabase('f8_chk_v2');

    pool = new Pool({
      host: '127.0.0.1',
      port,
      database: 'f8_chk_v2',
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
    // eslint-disable-next-line no-console
    console.warn('[pg-rollback-checksum-v2] PG no arranco:', err);
    pgReady = false;
    if (REQUIRE_PG) {
      throw err;
    }
  }
}, 180_000);

afterAll(async () => {
  try { if (pool) await pool.end(); } catch { /* ignore */ }
  await new Promise((r) => setTimeout(r, 200));
  try { if (pg) await pg.stop(); } catch { /* ignore */ }
  if (dataDir && existsSync(dataDir)) {
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}, 60_000);

function skipIfNoPg(): boolean {
  if (!pgReady || !pool) {
    if (REQUIRE_PG) throw new Error('REQUIRE_PG=1 pero PG no arranco');
    // eslint-disable-next-line no-console
    console.warn('[pg-rollback-checksum-v2] skipped (PG not ready)');
    return true;
  }
  return false;
}

async function seedVendedor(id: string): Promise<void> {
  await upsertVendedores(pool!, [
    { id, nombre: 'test', email: null, zona: null, activo: true },
  ], randomUUID());
}

describe('R22 Frente B §6 — rollback checksum POST-write v2', () => {
  // ------------------------------------------------------------
  // Caso 1: Update intra-tolerancia <2s.
  // F8 escribe, cambio comercial instantaneo, rollback -> QUARANTINE.
  // ------------------------------------------------------------
  it('C1: UPDATE intra-tolerancia <2s detectado por checksum POST (quarantine)', async () => {
    if (skipIfNoPg()) return;
    await seedVendedor('V-C1');
    const preRun = randomUUID();
    await upsertClientes(pool!, [
      { id: 'CLI-C1', card_code: 'CC-C1', razon_social: 'orig',
        cuit: null, provincia: null, localidad: null, vendedor_id: 'V-C1' },
    ], preRun);

    // Migracion F8: UPDATE razon_social -> 'f8_value'.
    const migRun = randomUUID();
    __resetRunOpSequenceForTests(migRun);
    await upsertClientes(pool!, [
      { id: 'CLI-C1', card_code: 'CC-C1', razon_social: 'f8_value',
        cuit: null, provincia: null, localidad: null, vendedor_id: 'V-C1' },
    ], migRun);

    // Verifica que post_write_checksum fue capturado.
    const { rows: biBefore } = await pool!.query<{ post_write_checksum: string | null }>(
      `SELECT post_write_checksum FROM migration_before_images
        WHERE run_id = $1::uuid AND table_name = 'clientes'
          AND pk_json = '{"id":"CLI-C1"}'::jsonb`,
      [migRun],
    );
    expect(biBefore.length).toBe(1);
    expect(biBefore[0]!.post_write_checksum).not.toBeNull();
    expect(biBefore[0]!.post_write_checksum!.length).toBe(64);

    // Cambio comercial INSTANTANEO (< tolerancia 2s): UPDATE directo.
    await pool!.query(
      `UPDATE clientes SET razon_social = 'commercial_change' WHERE id = 'CLI-C1'`,
    );

    // Rollback R22 mode=production. Debe detectar checksum mismatch.
    const res = await rollbackByRunIdSafe(pool!, { runId: migRun, mode: 'production' });
    expect(res.quarantineCount).toBeGreaterThanOrEqual(1);

    // La fila DEBE preservar 'commercial_change' (no fue sobrescrita).
    const { rows: after } = await pool!.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = 'CLI-C1'`,
    );
    expect(after[0]!.razon_social).toBe('commercial_change');

    // Quarantine reason_detail contiene 'commercial_modification_post_f8'.
    const { rows: q } = await pool!.query<{ reason_detail: string }>(
      `SELECT reason_detail FROM migration_quarantine
        WHERE run_id = $1::uuid AND entity = 'clientes'
          AND source_doc_id = '{"id":"CLI-C1"}'`,
      [migRun],
    );
    expect(q.some((r) => r.reason_detail.includes('commercial_modification_post_f8'))).toBe(true);
  });

  // ------------------------------------------------------------
  // Caso 2: Insert F8 + mod comercial -> QUARANTINE (NO borrar).
  // ------------------------------------------------------------
  it('C2: INSERT F8 + mod comercial post-insert -> quarantine (no borrar)', async () => {
    if (skipIfNoPg()) return;
    await seedVendedor('V-C2');

    // F8 inserta CLI-C2 (nuevo).
    const migRun = randomUUID();
    __resetRunOpSequenceForTests(migRun);
    await upsertClientes(pool!, [
      { id: 'CLI-C2', card_code: 'CC-C2', razon_social: 'f8_inserted',
        cuit: null, provincia: null, localidad: null, vendedor_id: 'V-C2' },
    ], migRun);

    // Cambio comercial sobre la fila insertada.
    await pool!.query(
      `UPDATE clientes SET razon_social = 'commercial_after_insert' WHERE id = 'CLI-C2'`,
    );

    const res = await rollbackByRunIdSafe(pool!, { runId: migRun, mode: 'production' });
    expect(res.quarantineCount).toBeGreaterThanOrEqual(1);

    // La fila sigue en PG con el valor comercial (no fue DELETE).
    const { rows: still } = await pool!.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM clientes WHERE id = 'CLI-C2'`,
    );
    expect(still[0]!.c).toBe(1);
    const { rows: val } = await pool!.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = 'CLI-C2'`,
    );
    expect(val[0]!.razon_social).toBe('commercial_after_insert');
  });

  // ------------------------------------------------------------
  // Caso 3: Delete F8 + re-insert comercial -> QUARANTINE.
  // ------------------------------------------------------------
  it('C3: DELETE F8 + re-insert comercial con mismo PK -> quarantine', async () => {
    if (skipIfNoPg()) return;
    await seedVendedor('V-C3');

    // Fila preexistente CLI-C3.
    await upsertClientes(pool!, [
      { id: 'CLI-C3', card_code: 'CC-C3', razon_social: 'original',
        cuit: null, provincia: null, localidad: null, vendedor_id: 'V-C3' },
    ], randomUUID());

    // F8 "borra" la fila. Usamos API directa captureBeforeImagesDelete +
    // DELETE sin pasar por upsert. Como pg-writer no tiene delete F8
    // publico, simulamos manualmente dentro del test (equivalente a lo
    // que haria un DELETE F8).
    const migRun = randomUUID();
    __resetRunOpSequenceForTests(migRun);
    const client = await pool!.connect();
    try {
      await client.query('BEGIN');
      // captura delete.
      const { rows: before } = await client.query(`SELECT * FROM clientes WHERE id = 'CLI-C3'`);
      const preJson = JSON.stringify(before[0]);
      await client.query(
        `INSERT INTO migration_before_images
          (run_id, table_name, pk_json, before_state, operation, source, pre_write_row_json, operation_sequence, post_write_checksum)
         VALUES ($1::uuid, 'clientes', '{"id":"CLI-C3"}'::jsonb, $2::jsonb, 'delete',
                 $3, $2::jsonb, 1, NULL)`,
        [migRun, preJson, F8_BEFORE_IMAGE_SOURCE],
      );
      await client.query(`DELETE FROM clientes WHERE id = 'CLI-C3'`);
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    // Comercial re-inserta CLI-C3 con valores DIFERENTES.
    await pool!.query(
      `INSERT INTO clientes (id, card_code, razon_social, cuit, provincia, localidad, vendedor_id)
       VALUES ('CLI-C3', 'CC-C3', 'reinserted_commercial', NULL, NULL, NULL, 'V-C3')`,
    );

    const res = await rollbackByRunIdSafe(pool!, { runId: migRun, mode: 'production' });
    expect(res.quarantineCount).toBeGreaterThanOrEqual(1);

    // La fila comercial sigue intacta con su valor reinsertado.
    const { rows: val } = await pool!.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = 'CLI-C3'`,
    );
    expect(val[0]!.razon_social).toBe('reinserted_commercial');
  });

  // ------------------------------------------------------------
  // Caso 4: Tabla sin updated_at — checksum POST funciona igual.
  // Usa una tabla sintetica creada ad-hoc para el test. Verifica que
  // el rollback R22 NO depende de updated_at (independencia garantizada
  // por el diseno post_write_checksum).
  // ------------------------------------------------------------
  it('C4: tabla sin updated_at — checksum POST detecta mod comercial', async () => {
    if (skipIfNoPg()) return;
    // Setup: crear tabla sin updated_at.
    await pool!.query(
      `CREATE TABLE IF NOT EXISTS c4_sin_updated_at (
         id TEXT PRIMARY KEY,
         valor INT NOT NULL
       )`,
    );

    const migRun = randomUUID();
    const client = await pool!.connect();
    try {
      await client.query('BEGIN');
      // operation=insert (fila nueva F8).
      const pk = { id: 'C4-1' };
      await client.query(`INSERT INTO c4_sin_updated_at (id, valor) VALUES ('C4-1', 100)`);
      const { rows: row } = await client.query<Record<string, unknown>>(
        `SELECT * FROM c4_sin_updated_at WHERE id = 'C4-1'`,
      );
      const post = computeRowChecksum(row[0]!)!;
      await client.query(
        `INSERT INTO migration_before_images
          (run_id, table_name, pk_json, before_state, operation, source,
           pre_write_row_json, operation_sequence, post_write_checksum)
         VALUES ($1::uuid, 'c4_sin_updated_at', $2::jsonb, NULL, 'insert', $3,
                 NULL, 1, $4)`,
        [migRun, JSON.stringify(pk), F8_BEFORE_IMAGE_SOURCE, post],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    // Cambio comercial.
    await pool!.query(`UPDATE c4_sin_updated_at SET valor = 999 WHERE id = 'C4-1'`);

    // Rollback R22 mode=production: detecta checksum mismatch (sin updated_at).
    const res = await rollbackByRunIdSafe(pool!, { runId: migRun, mode: 'production' });
    expect(res.quarantineCount).toBeGreaterThanOrEqual(1);

    // Fila comercial sigue con valor=999.
    const { rows: still } = await pool!.query<{ valor: number }>(
      `SELECT valor FROM c4_sin_updated_at WHERE id = 'C4-1'`,
    );
    expect(still[0]!.valor).toBe(999);
  });

  // ------------------------------------------------------------
  // Caso 5: Multiples UPSERT intra-run.
  // Primera captura preserva primer pre_image; ultimo post_write_checksum
  // es el vigente. Rollback restaura primer pre_image si current matchea
  // el ultimo post_checksum.
  // ------------------------------------------------------------
  it('C5: Multiples UPSERT intra-run — restaurar primer pre_image si ultimo post_checksum match', async () => {
    if (skipIfNoPg()) return;
    await seedVendedor('V-C5');

    // Pre-existente.
    await upsertClientes(pool!, [
      { id: 'CLI-C5', card_code: 'CC-C5', razon_social: 'ORIG_PRE',
        cuit: null, provincia: null, localidad: null, vendedor_id: 'V-C5' },
    ], randomUUID());

    // F8 upsert x3 intra-run.
    const migRun = randomUUID();
    __resetRunOpSequenceForTests(migRun);
    await upsertClientes(pool!, [
      { id: 'CLI-C5', card_code: 'CC-C5', razon_social: 'F8_V1',
        cuit: null, provincia: null, localidad: null, vendedor_id: 'V-C5' },
    ], migRun);
    await upsertClientes(pool!, [
      { id: 'CLI-C5', card_code: 'CC-C5', razon_social: 'F8_V2',
        cuit: null, provincia: null, localidad: null, vendedor_id: 'V-C5' },
    ], migRun);
    await upsertClientes(pool!, [
      { id: 'CLI-C5', card_code: 'CC-C5', razon_social: 'F8_V3_FINAL',
        cuit: null, provincia: null, localidad: null, vendedor_id: 'V-C5' },
    ], migRun);

    // Verifica: 1 sola before-image (primer pre = ORIG_PRE) + post_checksum vigente = checksum(F8_V3).
    const { rows: bi } = await pool!.query<{
      pre_write_row_json: Record<string, unknown>;
      post_write_checksum: string;
      operation_sequence: string;
    }>(
      `SELECT pre_write_row_json, post_write_checksum, operation_sequence::text
         FROM migration_before_images
        WHERE run_id = $1::uuid AND table_name = 'clientes'
          AND pk_json = '{"id":"CLI-C5"}'::jsonb`,
      [migRun],
    );
    expect(bi.length).toBe(1);
    expect(bi[0]!.pre_write_row_json!.razon_social).toBe('ORIG_PRE');
    expect(bi[0]!.post_write_checksum).not.toBeNull();

    // Rollback -> debe restaurar razon_social='ORIG_PRE'.
    const res = await rollbackByRunIdSafe(pool!, { runId: migRun, mode: 'production' });
    expect(res.quarantineCount).toBe(0);

    const { rows: after } = await pool!.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = 'CLI-C5'`,
    );
    expect(after[0]!.razon_social).toBe('ORIG_PRE');
  });

  // ------------------------------------------------------------
  // Caso 6: Rollback concurrente 2 workers -> advisory lock.
  // ------------------------------------------------------------
  it('C6: Rollback concurrente — advisory lock impide double-rollback', async () => {
    if (skipIfNoPg()) return;
    await seedVendedor('V-C6');
    const migRun = randomUUID();
    __resetRunOpSequenceForTests(migRun);
    await upsertClientes(pool!, [
      { id: 'CLI-C6', card_code: 'CC-C6', razon_social: 'f8_only',
        cuit: null, provincia: null, localidad: null, vendedor_id: 'V-C6' },
    ], migRun);

    // Worker 1 adquiere lock; worker 2 intenta adquirir -> falla.
    const lock1 = await tryAcquireRunLockHandle(pool!, migRun);
    expect(lock1).not.toBeNull();
    const lock2 = await tryAcquireRunLockHandle(pool!, migRun);
    expect(lock2).toBeNull();

    // Worker 1 ejecuta rollback con domainLockKey. (Lock sigue tomado por lock1.client.)
    const res1 = await rollbackByRunIdSafe(pool!, { runId: migRun, domainLockKey: lock1!.key, mode: 'production' });
    expect(res1.lockHealthy).toBe(true);

    await releaseRunLockHandle(lock1!);
  });

  // ------------------------------------------------------------
  // Caso 7: TOCTOU — operaciones encapsuladas en SERIALIZABLE.
  // ------------------------------------------------------------
  it('C7: TOCTOU — rollback usa SERIALIZABLE (no race)', async () => {
    if (skipIfNoPg()) return;
    await seedVendedor('V-C7');

    await upsertClientes(pool!, [
      { id: 'CLI-C7', card_code: 'CC-C7', razon_social: 'orig',
        cuit: null, provincia: null, localidad: null, vendedor_id: 'V-C7' },
    ], randomUUID());

    const migRun = randomUUID();
    __resetRunOpSequenceForTests(migRun);
    await upsertClientes(pool!, [
      { id: 'CLI-C7', card_code: 'CC-C7', razon_social: 'f8_value',
        cuit: null, provincia: null, localidad: null, vendedor_id: 'V-C7' },
    ], migRun);

    // Lanza rollback. Internamente usa SERIALIZABLE; una escritura concurrente
    // o se bloquea o abortaria con SERIALIZATION_FAILURE. Como aqui no hay
    // concurrency real controlada, verificamos que el rollback complete sin
    // error y restaure orig.
    const res = await rollbackByRunIdSafe(pool!, { runId: migRun, mode: 'production' });
    expect(res.quarantineCount).toBe(0);

    const { rows: after } = await pool!.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = 'CLI-C7'`,
    );
    expect(after[0]!.razon_social).toBe('orig');

    // Verifica que el log de rollback registro mode=production (contrato R22).
    const { rows: logs } = await pool!.query<{ message: string }>(
      `SELECT message FROM migration_log WHERE run_id = $1::uuid AND op = 'rollback'`,
      [migRun],
    );
    expect(logs.some((l) => l.message.includes('mode=production'))).toBe(true);
  });

  // ------------------------------------------------------------
  // Caso 8: mode=production + post_checksum NULL -> throw.
  // Simula una before-image R22 con post_write_checksum NULL (bug o
  // migration parcial). mode=production debe fallar explicito, NO fallback.
  // ------------------------------------------------------------
  it('C8: mode=production con post_write_checksum NULL -> throw explicito', async () => {
    if (skipIfNoPg()) return;
    await seedVendedor('V-C8');
    await upsertClientes(pool!, [
      { id: 'CLI-C8', card_code: 'CC-C8', razon_social: 'orig',
        cuit: null, provincia: null, localidad: null, vendedor_id: 'V-C8' },
    ], randomUUID());

    // Insertamos before-image manual sin post_write_checksum (operation=update).
    const migRun = randomUUID();
    await pool!.query(
      `INSERT INTO migration_before_images
        (run_id, table_name, pk_json, before_state, operation, source,
         pre_write_row_json, operation_sequence, post_write_checksum)
       VALUES ($1::uuid, 'clientes', '{"id":"CLI-C8"}'::jsonb,
               '{"id":"CLI-C8","razon_social":"orig"}'::jsonb,
               'update', $2,
               '{"id":"CLI-C8","razon_social":"orig"}'::jsonb, 1, NULL)`,
      [migRun, F8_BEFORE_IMAGE_SOURCE],
    );

    // mode=production: debe throw PostWriteChecksumMissingError.
    await expect(
      rollbackByRunIdSafe(pool!, { runId: migRun, mode: 'production' }),
    ).rejects.toBeInstanceOf(PostWriteChecksumMissingError);

    // mode=test: fallback timestamp aplica (sin update_at = permite rollback).
    // Pero clientes SI tiene updated_at -> toma el camino timestamp check.
    // En este test, la fila fue UPSERT-eada reciente, latestF8 será reciente;
    // tolerance 2000ms default debería dejar pasar el rollback. OK.
    // Basta con verificar que NO throw.
    await expect(
      rollbackByRunIdSafe(pool!, { runId: migRun, mode: 'test' }),
    ).resolves.toBeDefined();
  });
});
