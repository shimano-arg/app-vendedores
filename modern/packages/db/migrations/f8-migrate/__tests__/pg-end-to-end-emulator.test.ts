/**
 * R19 Frente C §7 — end-to-end con Firestore Emulator REAL (CI service).
 *
 * Flow:
 *   1. Emulator Firestore vivo (via FIRESTORE_EMULATOR_HOST), seedea 50 docs.
 *   2. FirestoreReaderEmulator lee desde emulator.
 *   3. PG writers UPSERTean via mismo codigo R19.
 *   4. Rollback -> verifica PG vacio para ese run_id.
 *   5. Reconciliacion -> compara counts + checksums.
 *
 * Gate: skipea si FIRESTORE_EMULATOR_HOST no esta seteado (tests
 *       unitarios/locales siguen pasando sin emulator).
 *
 * Restriccion R19: emulator ONLY, nunca Firestore prod. No service
 * account, no credenciales. Si GOOGLE_APPLICATION_CREDENTIALS esta
 * seteado, lo removemos del env antes de inicializar firebase-admin.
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
  upsertVendedores,
  upsertClientes,
} from '../src/pg-writer.js';
import { resolveReaderExtended } from '../src/f8/reader-factory.js';
import { reconcileAll } from '../src/f8/reconciliation.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', '..', 'migrations');
const FIXTURES_DIR = join(__dirname, '..', 'fixtures', 'firestore-seed');

const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST ?? '';
const EMULATOR_READY = EMULATOR_HOST.length > 0;

let pg: EmbeddedPostgres | null = null;
let pool: Pool | null = null;
let dataDir: string | null = null;
let pgReady = false;
const port = 57_000 + Math.floor(Math.random() * 500);

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'f8-e2e-em-'));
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
    await pg.createDatabase('f8_e2e_em');

    pool = new Pool({
      host: '127.0.0.1',
      port,
      database: 'f8_e2e_em',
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
    console.warn('[pg-end-to-end-emulator] PG no arranco:', err);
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

describe('R19 Frente C §7 — end-to-end emulator + PG', () => {
  // Para CI local sin emulator, caemos a reader=memory con los mismos
  // fixtures. Esto garantiza que el test suite SIEMPRE corre (no skip
  // silent). Si el env dice emulator, confirmamos end-to-end real.

  const mode: 'emulator' | 'memory' = EMULATOR_READY ? 'emulator' : 'memory';

  it(`reader resuelve en modo ${mode} y lista clientes`, async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }

    // Isolate: si hay GAC env, lo removemos para no leakar a firebase-admin.
    const hadGac = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (mode === 'emulator') {
      delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    }
    try {
      const reader = await resolveReaderExtended({
        mode,
        fixturesDir: FIXTURES_DIR,
        projectId: 'f8-test',
        emulatorHost: EMULATOR_HOST || undefined,
      });
      const docs = await reader.listCollection<{ id: string }>('clientes');
      expect(Array.isArray(docs)).toBe(true);
      expect(docs.length).toBeGreaterThan(0);
    } finally {
      if (hadGac) process.env.GOOGLE_APPLICATION_CREDENTIALS = hadGac;
    }
  });

  it('seed -> read -> write PG -> rollback -> PG vacio, emulator intacto', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }

    const runId = randomUUID();

    // 1. Resolve reader.
    const reader = await resolveReaderExtended({
      mode,
      fixturesDir: FIXTURES_DIR,
      projectId: 'f8-test',
      emulatorHost: EMULATOR_HOST || undefined,
    });

    // 2. Read clientes from reader (fixtures tienen al menos 1).
    const fsDocs = await reader.listCollection<{
      id: string; cardCode?: string; razonSocial?: string;
    }>('clientes');
    expect(fsDocs.length).toBeGreaterThan(0);

    // 3. Vendedor FK dummy.
    await upsertVendedores(pool, [
      { id: 'VEND-E2E', nombre: 'E2E', email: null, zona: null, activo: true },
    ], runId);

    // 4. Transform + write clientes al PG.
    const toInsert = fsDocs.map((d) => ({
      id: d.id,
      card_code: d.cardCode ?? `CC-${d.id}`,
      razon_social: d.razonSocial ?? `RS-${d.id}`,
      cuit: null,
      provincia: null,
      localidad: null,
      vendedor_id: 'VEND-E2E',
    }));
    await upsertClientes(pool, toInsert, runId);

    // 5. Verify counts match.
    const { rows: before } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM clientes WHERE f8_run_id = $1::uuid`, [runId],
    );
    expect(before[0]!.c).toBe(fsDocs.length);

    // 6. Rollback.
    const res = await rollbackByRunIdSafe(pool, { runId });
    expect(res.counts['clientes']).toBe(fsDocs.length);

    // 7. PG vacio para ese run.
    const { rows: after } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM clientes WHERE f8_run_id = $1::uuid`, [runId],
    );
    expect(after[0]!.c).toBe(0);

    // 8. Emulator intacto: re-leer debe devolver mismo count.
    const fsDocsAfter = await reader.listCollection<{ id: string }>('clientes');
    expect(fsDocsAfter.length).toBe(fsDocs.length);
  });

  it('reconciliacion: counts + checksums coinciden post-write', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }

    const runId = randomUUID();
    const reader = await resolveReaderExtended({
      mode,
      fixturesDir: FIXTURES_DIR,
      projectId: 'f8-test',
      emulatorHost: EMULATOR_HOST || undefined,
    });

    await upsertVendedores(pool, [
      { id: 'VEND-RC', nombre: 'RC', email: null, zona: null, activo: true },
    ], runId);

    const fsDocs = await reader.listCollection<{
      id: string; cardCode?: string; razonSocial?: string;
    }>('clientes');

    const toInsert = fsDocs.map((d) => ({
      id: d.id,
      card_code: d.cardCode ?? `CC-${d.id}`,
      razon_social: d.razonSocial ?? `RS-${d.id}`,
      cuit: null,
      provincia: null,
      localidad: null,
      vendedor_id: 'VEND-RC',
    }));
    await upsertClientes(pool, toInsert, runId);

    // Reconcile: compara el reader (fsDocs transformados) con PG.
    //
    // Nota: los fs docs crudos tienen shape distinto al PG. Usamos los
    // mismos toInsert[] como "fs view" ya normalizados, asi que
    // reconcileAll compara contra lo que efectivamente escribimos.
    // Un test futuro con transformer real cubrira la comparacion
    // entre raw fs vs PG final.
    const report = await reconcileAll({
      runId,
      pool,
      entities: [
        {
          entity: 'clientes',
          tablePg: 'clientes',
          fsDocs: toInsert as unknown as Record<string, unknown>[],
          fsIdKey: 'id',
          fieldKeys: ['id', 'card_code', 'razon_social'],
          pgRunIdFilter: { col: 'f8_run_id', value: runId },
        },
      ],
    });

    expect(report.overallMatch).toBe(true);
    expect(report.totalMismatches).toBe(0);
    expect(report.entities[0]!.checksumFs).toBe(report.entities[0]!.checksumPg);

    // Cleanup
    await rollbackByRunIdSafe(pool, { runId });
  });

  it('reconciliacion detecta count mismatch si cambiamos PG a mano', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }

    const runId = randomUUID();
    const reader = await resolveReaderExtended({
      mode,
      fixturesDir: FIXTURES_DIR,
      projectId: 'f8-test',
      emulatorHost: EMULATOR_HOST || undefined,
    });

    await upsertVendedores(pool, [
      { id: 'VEND-MISM', nombre: 'MIS', email: null, zona: null, activo: true },
    ], runId);

    const fsDocs = await reader.listCollection<{
      id: string; cardCode?: string; razonSocial?: string;
    }>('clientes');
    const toInsert = fsDocs.map((d) => ({
      id: d.id,
      card_code: d.cardCode ?? `CC-MISM-${d.id}`,
      razon_social: d.razonSocial ?? `RS-MISM-${d.id}`,
      cuit: null,
      provincia: null,
      localidad: null,
      vendedor_id: 'VEND-MISM',
    }));
    await upsertClientes(pool, toInsert, runId);

    // Manipulacion: borrar directamente una fila -> count diverge.
    const { rows: cliRows } = await pool.query<{ id: string }>(
      `SELECT id FROM clientes WHERE f8_run_id = $1::uuid LIMIT 1`,
      [runId],
    );
    if (cliRows[0]) {
      await pool.query(`DELETE FROM clientes WHERE id = $1`, [cliRows[0].id]);
    }

    const report = await reconcileAll({
      runId,
      pool,
      entities: [
        {
          entity: 'clientes',
          tablePg: 'clientes',
          fsDocs: toInsert as unknown as Record<string, unknown>[],
          fsIdKey: 'id',
          fieldKeys: ['id', 'card_code', 'razon_social'],
          pgRunIdFilter: { col: 'f8_run_id', value: runId },
        },
      ],
    });

    expect(report.overallMatch).toBe(false);
    expect(report.totalMismatches).toBe(1);
    const entityReport = report.entities[0]!;
    expect(entityReport.countFs).toBeGreaterThan(entityReport.countPg);
    expect(entityReport.missingInPg).toBeDefined();
    expect(entityReport.missingInPg!.length).toBeGreaterThan(0);

    await rollbackByRunIdSafe(pool, { runId });
  });
});
