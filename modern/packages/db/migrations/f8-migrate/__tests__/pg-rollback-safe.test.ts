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

import {
  rollbackByRunId,
  rollbackByRunIdSafe,
  rollbackByRunIdLegacy,
  upsertClientes,
  upsertVendedores,
  tryAcquireRunLockHandle,
  releaseRunLockHandle,
  RollbackFailClosedError,
} from '../src/pg-writer.js';
import {
  F8_BEFORE_IMAGE_SOURCE,
  captureBeforeImagesAppendOnly,
} from '../src/f8/before-images-writer.js';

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

  // ============================================================
  // R19 Frente C §6 — Casos A-E ampliados.
  // ============================================================

  it('Caso A: multiples updates mismo doc preservan estado PRE-primer-update', async () => {
    // R19 §6 problema 3: antes guardaba cada update y rollback usaba el mas
    // antiguo; ahora UNIQUE + ON CONFLICT DO NOTHING garantiza que solo la
    // PRIMERA captura persista. Restore = estado INICIAL.
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const preRunId = randomUUID();
    const migRunId = randomUUID();

    await upsertVendedores(pool, [
      { id: 'VEND-R19-A', nombre: 'V', email: null, zona: null, activo: true },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R19-A', card_code: 'CC-R19-A', razon_social: 'INITIAL', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R19-A' },
    ], preRunId);

    // migRunId hace 3 UPDATEs secuenciales sobre el mismo registro.
    for (const name of ['first', 'second', 'third']) {
      await upsertClientes(pool, [
        { id: 'CLI-R19-A', card_code: 'CC-R19-A', razon_social: name, cuit: null,
          provincia: null, localidad: null, vendedor_id: 'VEND-R19-A' },
      ], migRunId);
    }

    // Solo UNA before-image persiste para (migRunId, CLI-R19-A).
    // Uso pk_json = JSONB literal (no cast a text; PG JSONB->text agrega espacios).
    const { rows: bis } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM migration_before_images
        WHERE run_id = $1::uuid AND table_name = 'clientes'
          AND pk_json = '{"id":"CLI-R19-A"}'::jsonb`,
      [migRunId],
    );
    expect(bis[0]!.c).toBe(1);

    // Rollback -> debe restaurar a 'INITIAL', NO a 'second' ni 'third'.
    await rollbackByRunIdSafe(pool, { runId: migRunId });

    const { rows: after } = await pool.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = 'CLI-R19-A'`,
    );
    expect(after[0]!.razon_social).toBe('INITIAL');
  });

  it('Caso B: op comercial con source distinto NO se revierte', async () => {
    // R19 §6 problema 4: rollback filtra por source='f8-migration'.
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const migRunId = randomUUID();
    const commercialRunId = randomUUID();

    await upsertVendedores(pool, [
      { id: 'VEND-R19-B', nombre: 'V', email: null, zona: null, activo: true },
    ], randomUUID());

    // F8 inserta un cliente.
    await upsertClientes(pool, [
      { id: 'CLI-R19-B', card_code: 'CC-R19-B', razon_social: 'f8_insert', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R19-B' },
    ], migRunId);

    // Op comercial (otro source) toca otro cliente y deja su before-image.
    await pool.query(
      `INSERT INTO clientes (id, card_code, razon_social, vendedor_id)
       VALUES ('CLI-R19-B-COM', 'CC-R19-B-COM', 'commercial_only', 'VEND-R19-B')
       ON CONFLICT (id) DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO migration_before_images
         (run_id, table_name, pk_json, before_state, operation, source)
       VALUES ($1::uuid, 'clientes', '{"id":"CLI-R19-B-COM"}'::jsonb,
               NULL, 'insert', 'commercial-ops')
       ON CONFLICT DO NOTHING`,
      [commercialRunId],
    );

    // Rollback migRunId. Solo debe revertir CLI-R19-B (source='f8-migration').
    const res = await rollbackByRunIdSafe(pool, { runId: migRunId });

    // CLI-R19-B eliminado.
    const { rows: delCheck } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM clientes WHERE id = 'CLI-R19-B'`,
    );
    expect(delCheck[0]!.c).toBe(0);
    // CLI-R19-B-COM intacto.
    const { rows: intactCheck } = await pool.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = 'CLI-R19-B-COM'`,
    );
    expect(intactCheck[0]?.razon_social).toBe('commercial_only');

    // Rollback counter solo cuenta clientes (una fila).
    expect(res.counts['clientes']).toBe(1);
  });

  it('Caso C: topological sort borra pedido_lineas antes que pedidos (sin FK violation)', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }

    // Setup: vendedor + cliente FK-safe.
    const preRunId = randomUUID();
    const migRunId = randomUUID();
    await upsertVendedores(pool, [
      { id: 'VEND-R19-C', nombre: 'v', email: null, zona: null, activo: true },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R19-C', card_code: 'CC-R19-C', razon_social: 'c', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R19-C' },
    ], preRunId);

    // F8 inserta pedido + linea en el migRunId.
    // Insertar directamente + before-images manuales para no depender de las
    // collections (que serializan UUID como string).
    const pedidoId = randomUUID();
    const lineaId = randomUUID();
    const txClient = await pool.connect();
    try {
      await txClient.query('BEGIN');
      await txClient.query(
        `INSERT INTO pedidos (id, cliente_id, vendedor_id, state, f8_run_id)
         VALUES ($1::uuid, 'CLI-R19-C', 'VEND-R19-C', 'draft', $2::uuid)`,
        [pedidoId, migRunId],
      );
      await txClient.query(
        `INSERT INTO migration_before_images
           (run_id, table_name, pk_json, before_state, operation, source)
         VALUES ($1::uuid, 'pedidos', jsonb_build_object('id', $2::text), NULL, 'insert', 'f8-migration')
         ON CONFLICT DO NOTHING`,
        [migRunId, pedidoId],
      );
      await txClient.query(
        `INSERT INTO pedido_lineas (id, pedido_id, sku, cantidad, precio_unitario, qty_open)
         VALUES ($1::uuid, $2::uuid, 'SKU-C', 1, 100, 1)`,
        [lineaId, pedidoId],
      );
      await txClient.query(
        `INSERT INTO migration_before_images
           (run_id, table_name, pk_json, before_state, operation, source)
         VALUES ($1::uuid, 'pedido_lineas', jsonb_build_object('id', $2::text), NULL, 'insert', 'f8-migration')
         ON CONFLICT DO NOTHING`,
        [migRunId, lineaId],
      );
      await txClient.query('COMMIT');
    } catch (err) {
      try { await txClient.query('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    } finally {
      txClient.release();
    }
    // Sanity ref to imported fn (not used in this branch; keeps tree-shake friendly).
    void captureBeforeImagesAppendOnly;

    // Rollback: topological sort procesa pedido_lineas ANTES que pedidos
    // -> DELETE linea -> DELETE pedido (sin FK violation).
    // R22: mode='test' tolera rows sin post_write_checksum (inserted manualmente).
    const res = await rollbackByRunIdSafe(pool, { runId: migRunId, mode: 'test' });

    expect(res.counts['pedido_lineas']).toBe(1);
    expect(res.counts['pedidos']).toBe(1);

    // Verifica que nada quedo.
    const { rows: p } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM pedidos WHERE id = $1::uuid`,
      [pedidoId],
    );
    expect(p[0]!.c).toBe(0);
  });

  it('Caso D: migration_before_images DROP -> rollback throws RollbackFailClosedError', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }

    const runId = randomUUID();

    // Simula tabla faltante renombrando temporalmente.
    await pool.query('ALTER TABLE migration_before_images RENAME TO migration_before_images_bak');
    try {
      await expect(
        rollbackByRunIdSafe(pool, { runId }),
      ).rejects.toThrowError(RollbackFailClosedError);
      // Tambien verifica el wrapper rollbackByRunId.
      await expect(
        rollbackByRunId(pool, runId),
      ).rejects.toThrowError(RollbackFailClosedError);
    } finally {
      await pool.query('ALTER TABLE migration_before_images_bak RENAME TO migration_before_images');
    }
  });

  it('Caso D2: columna source faltante -> rollback throws RollbackFailClosedError', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId = randomUUID();

    // Simula migracion 033 no aplicada: renombra columna temporalmente.
    await pool.query('ALTER TABLE migration_before_images RENAME COLUMN source TO source_bak');
    try {
      await expect(
        rollbackByRunIdSafe(pool, { runId }),
      ).rejects.toThrowError(RollbackFailClosedError);
    } finally {
      await pool.query('ALTER TABLE migration_before_images RENAME COLUMN source_bak TO source');
    }
  });

  it('Caso E: lock perdido mid-run -> AdvisoryLockLostError (NO partial commit)', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }

    const migRunId = randomUUID();
    await upsertVendedores(pool, [
      { id: 'VEND-R19-E', nombre: 'v', email: null, zona: null, activo: true },
    ], migRunId);

    // Simular lock perdido: pasar un domainLockKey que NO fue adquirido
    // -> pg_locks no lo tendra -> AdvisoryLockLostError.
    const fakeKey = '7777777777777777';
    await expect(
      rollbackByRunIdSafe(pool, { runId: migRunId, domainLockKey: fakeKey }),
    ).rejects.toThrow(/advisory lock .* was lost|AdvisoryLockLost/i);

    // Verifica que la fila NO fue borrada (no partial commit).
    const { rows: still } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM vendedores WHERE id = 'VEND-R19-E'`,
    );
    expect(still[0]!.c).toBe(1);
  });

  it('Caso E-bis: lock acquired correctamente -> rollback paso, lockHealthy=true', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const migRunId = randomUUID();
    await upsertVendedores(pool, [
      { id: 'VEND-R19-E2', nombre: 'v', email: null, zona: null, activo: true },
    ], migRunId);

    const handle = await tryAcquireRunLockHandle(pool, migRunId);
    expect(handle).not.toBeNull();
    try {
      const res = await rollbackByRunIdSafe(pool, {
        runId: migRunId,
        domainLockKey: handle!.key,
      });
      expect(res.lockHealthy).toBe(true);
      expect(res.counts['vendedores']).toBe(1);
    } finally {
      await releaseRunLockHandle(handle!);
    }
  });

  it('rollbackByRunIdLegacy() THROWS (eliminado R19 §6 problema 1)', () => {
    expect(() => rollbackByRunIdLegacy()).toThrow(RollbackFailClosedError);
    expect(() => rollbackByRunIdLegacy()).toThrow(/REMOVED|destructive/i);
  });

  it('source default = f8-migration (back-compat con rows pre-033)', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const runId = randomUUID();
    // Insert sin pasar source -> DEFAULT 'f8-migration'.
    await pool.query(
      `INSERT INTO migration_before_images
         (run_id, table_name, pk_json, before_state, operation)
       VALUES ($1::uuid, 'vendedores', '{"id":"X"}'::jsonb, NULL, 'insert')
       ON CONFLICT DO NOTHING`,
      [runId],
    );
    const { rows } = await pool.query<{ source: string }>(
      `SELECT source FROM migration_before_images WHERE run_id = $1::uuid LIMIT 1`,
      [runId],
    );
    expect(rows[0]!.source).toBe(F8_BEFORE_IMAGE_SOURCE);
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
