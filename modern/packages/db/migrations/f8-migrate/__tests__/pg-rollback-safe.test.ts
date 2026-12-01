/**
 * R18 §6 — tests para rollback seguro.
 *
 * Escenarios:
 *   1-6. Secuencia completa:
 *     1. Pre-existente A (value='orig').
 *     2. Migracion UPDATE A -> value='new' + INSERT B.
 *     3. Modificacion legitima post-migracion A -> value='user_change'.
 *     4. Rollback.
 *     5. Verifica A.value='user_change' preservado (rollback_conflict).
 *     6. Verifica B eliminado + quarantine row rollback_conflict.
 *
 * Boot: EmbeddedPostgres (igual que pg-end-to-end). Skipea si no arranca.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import EmbeddedPostgres from 'embedded-postgres';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, rmSync, mkdtempSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

import { rollbackByRunId, upsertClientes, upsertVendedores } from '../src/pg-writer.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', '..', 'migrations');

let pg: EmbeddedPostgres | null = null;
let pool: Pool | null = null;
let dataDir: string | null = null;
let pgReady = false;
const port = 55_500 + Math.floor(Math.random() * 500);

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'f8-rollback-safe-'));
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
    await pg.createDatabase('f8_rollback_test');

    pool = new Pool({
      host: '127.0.0.1',
      port,
      database: 'f8_rollback_test',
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
    console.warn('[pg-rollback-safe] EmbeddedPostgres no arranco; tests skipeados:', err);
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

describe('R18 §6 rollback seguro', () => {
  it('migracion 031 crea migration_before_images', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const { rows } = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables WHERE table_name = 'migration_before_images'
       ) AS exists`,
    );
    expect(rows[0]!.exists).toBe(true);
  });

  it('captura before-image al UPDATE (fila preexistente)', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId = randomUUID();

    // Vendedor requerido para FK clientes.vendedor_id.
    await upsertVendedores(pool, [
      { id: 'VEND-SIM-BI-1', nombre: 'Test', email: null, zona: null, activo: true },
    ], runId);

    // Fase 1: insertar registro pre-existente (sin before-image, usando runId distinto).
    const preRunId = randomUUID();
    await upsertClientes(pool, [
      { id: 'CLI-BI-1', card_code: 'CC-BI-1', razon_social: 'ORIG', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-SIM-BI-1' },
    ], preRunId);

    // Fase 2: segundo run actualiza ORIG -> NEW.
    await upsertClientes(pool, [
      { id: 'CLI-BI-1', card_code: 'CC-BI-1', razon_social: 'NEW', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-SIM-BI-1' },
    ], runId);

    // Verificar before-image capturada con operation='update'.
    const { rows: bi } = await pool.query<{
      operation: string;
      before_state: Record<string, unknown>;
    }>(
      `SELECT operation, before_state FROM migration_before_images
        WHERE run_id = $1::uuid AND table_name = 'clientes'
          AND pk_json = '{"id":"CLI-BI-1"}'::jsonb
        ORDER BY id DESC LIMIT 1`,
      [runId],
    );
    expect(bi.length).toBe(1);
    expect(bi[0]!.operation).toBe('update');
    expect(bi[0]!.before_state.razon_social).toBe('ORIG');
  });

  it('captura before-image al INSERT (fila nueva) con before_state=NULL', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId = randomUUID();
    await upsertVendedores(pool, [
      { id: 'VEND-SIM-BI-2', nombre: 'N', email: null, zona: null, activo: true },
    ], runId);

    const { rows: bi } = await pool.query<{
      operation: string;
      before_state: Record<string, unknown> | null;
    }>(
      `SELECT operation, before_state FROM migration_before_images
        WHERE run_id = $1::uuid AND table_name = 'vendedores'`,
      [runId],
    );
    expect(bi.length).toBe(1);
    expect(bi[0]!.operation).toBe('insert');
    expect(bi[0]!.before_state).toBeNull();
  });

  it('R18 §6 pasos 1-6: rollback preserva modificacion legitima post-migracion', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const preRunId = randomUUID();
    const migRunId = randomUUID();

    // Vendedor dummy FK.
    await upsertVendedores(pool, [
      { id: 'VEND-SIM-RLB', nombre: 'V', email: null, zona: null, activo: true },
    ], preRunId);

    // Paso 1: Pre-existente A con value='orig'.
    await upsertClientes(pool, [
      { id: 'CLI-RLB-A', card_code: 'CC-RLB-A', razon_social: 'orig', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-SIM-RLB' },
    ], preRunId);

    // Paso 2: Migracion actualiza A->new y crea B.
    await upsertClientes(pool, [
      { id: 'CLI-RLB-A', card_code: 'CC-RLB-A', razon_social: 'new', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-SIM-RLB' },
      { id: 'CLI-RLB-B', card_code: 'CC-RLB-B', razon_social: 'B-new', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-SIM-RLB' },
    ], migRunId);

    // Paso 3: Modificacion legitima post-migracion A -> 'user_change'.
    //         Esto simula un write directo (no F8) despues de la migracion.
    //         Para que el rollback DETECTE conflicto, debe existir un
    //         before_image POSTERIOR al de migRunId con otro run_id.
    const userRunId = randomUUID();
    await pool.query(
      `INSERT INTO migration_before_images (run_id, table_name, pk_json, before_state, operation)
       VALUES ($1::uuid, 'clientes', '{"id":"CLI-RLB-A"}'::jsonb,
               '{"id":"CLI-RLB-A","razon_social":"new"}'::jsonb, 'update')`,
      [userRunId],
    );
    await pool.query(
      `UPDATE clientes SET razon_social = 'user_change' WHERE id = 'CLI-RLB-A'`,
    );

    // Paso 4: Ejecutar rollback de la migracion.
    const result = await rollbackByRunId(pool, migRunId);

    // Paso 5: A.value = 'user_change' preservado (no overwrite).
    const { rows: aAfter } = await pool.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = 'CLI-RLB-A'`,
    );
    expect(aAfter[0]!.razon_social).toBe('user_change');

    // Quarantine debe tener row rollback_conflict para CLI-RLB-A.
    const { rows: q } = await pool.query<{ entity: string; source_doc_id: string; reason_code: string }>(
      `SELECT entity, source_doc_id, reason_code FROM migration_quarantine
        WHERE run_id = $1::uuid AND reason_code = 'rollback_conflict'`,
      [migRunId],
    );
    expect(q.length).toBeGreaterThanOrEqual(1);
    const conflictedPks = q.map((r) => r.source_doc_id);
    expect(conflictedPks.some((p) => p.includes('CLI-RLB-A'))).toBe(true);

    // Paso 6: B eliminado (no tenia modificacion post-migracion).
    const { rows: bAfter } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM clientes WHERE id = 'CLI-RLB-B'`,
    );
    expect(bAfter[0]!.c).toBe(0);
    expect(result['clientes']).toBeGreaterThanOrEqual(1);
  });

  it('rollback NO deja huerfanos si no hay FK dependiente', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId = randomUUID();
    // Inserta vendedor nuevo + rollbackea.
    await upsertVendedores(pool, [
      { id: 'VEND-SIM-ORPH', nombre: 'Orphan test', email: null, zona: null, activo: true },
    ], runId);
    await rollbackByRunId(pool, runId);
    const { rows } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM vendedores WHERE id = 'VEND-SIM-ORPH'`,
    );
    expect(rows[0]!.c).toBe(0);
  });

  it('rollback restaura UPDATE preexistente a before_state', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const preRunId = randomUUID();
    const migRunId = randomUUID();

    await upsertVendedores(pool, [
      { id: 'VEND-SIM-RESTORE', nombre: 'Original Name', email: 'test@sim.local',
        zona: 'Z1', activo: true },
    ], preRunId);

    // Migracion sobrescribe name/email/zona.
    await upsertVendedores(pool, [
      { id: 'VEND-SIM-RESTORE', nombre: 'Changed Name', email: 'new@sim.local',
        zona: 'Z2', activo: false },
    ], migRunId);

    // Verifica el cambio.
    const { rows: mid } = await pool.query<{ nombre: string }>(
      `SELECT nombre FROM vendedores WHERE id = 'VEND-SIM-RESTORE'`,
    );
    expect(mid[0]!.nombre).toBe('Changed Name');

    // Rollback.
    await rollbackByRunId(pool, migRunId);

    // Debe restaurar el estado ORIGINAL (pre-migracion).
    const { rows: after } = await pool.query<{
      nombre: string; email: string; zona: string; activo: boolean;
    }>(
      `SELECT nombre, email, zona, activo FROM vendedores WHERE id = 'VEND-SIM-RESTORE'`,
    );
    expect(after.length).toBe(1);
    expect(after[0]!.nombre).toBe('Original Name');
    expect(after[0]!.email).toBe('test@sim.local');
    expect(after[0]!.zona).toBe('Z1');
    expect(after[0]!.activo).toBe(true);
  });
});
