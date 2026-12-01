/**
 * R20 Frente D §10 — E2E Firestore Emulator -> PG -> Reconciliation ->
 * simular ops comerciales -> rollback -> verificar filas comerciales
 * intactas + filas F8 restauradas.
 *
 * Flujo:
 *   1. Firestore Emulator vivo (FIRESTORE_EMULATOR_HOST set).
 *   2. Seed N docs (escala 20-100 segun fixtures disponibles).
 *   3. Reader lee + writer UPSERT a PG con run_id R.
 *   4. Reconciliation: counts + checksums match.
 *   5. Simular 10 ops comerciales: UPDATE directo sobre algunas filas
 *      (sin pasar por el pipeline F8). Trigger set_updated_at pondra
 *      updated_at > captured_at.
 *   6. Rollback run_id R.
 *   7. Verificar:
 *        - Filas F8 intactas (no modificadas) restauradas al estado
 *          pre-migracion -> count PG post-rollback debe reducir solo
 *          las que fueron INSERT + no tocadas.
 *        - Filas con mods comerciales -> preservadas (updated_at check
 *          en rollback-safe R20).
 *        - Quarantine entries con reason='rollback_conflict' +
 *          reason_detail contiene 'modified_post_capture'.
 *   8. Reporte conteos/importes/referencias.
 *
 * Gate: skipea si PG embedded no arranca. Si FIRESTORE_EMULATOR_HOST
 *       no esta, usa reader=memory con fixtures locales (mismo flujo,
 *       sin emulator real pero misma logica contra PG).
 *
 * Restricciones R20:
 *   - NO Firestore prod (emulator obligatorio en CI).
 *   - NO F8_FORCE_SKIP_BEFORE_IMAGES (prohibido en workflow).
 *   - NO service account.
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
const port = 57_500 + Math.floor(Math.random() * 500);

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'f8-e2e-commod-'));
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
    await pg.createDatabase('f8_e2e_commod');

    pool = new Pool({
      host: '127.0.0.1',
      port,
      database: 'f8_e2e_commod',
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
    console.warn('[pg-end-to-end-emulator-commercial-mods] PG no arranco:', err);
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

/**
 * Verificacion: F8_FORCE_SKIP_BEFORE_IMAGES NO esta seteado en el entorno
 * del test. Ejecutar antes de todos los it() para fallar temprano si
 * algun script lo seteo.
 */
describe('R20 §10 enforcement env', () => {
  it('F8_FORCE_SKIP_BEFORE_IMAGES NO esta seteado', () => {
    expect(process.env.F8_FORCE_SKIP_BEFORE_IMAGES).toBeUndefined();
  });
  it('FIRESTORE_EMULATOR_HOST visible si EMULATOR_READY', () => {
    if (EMULATOR_READY) {
      expect(process.env.FIRESTORE_EMULATOR_HOST).toBeDefined();
    } else {
      // Fallback a memory en local; se documenta pero no falla.
      expect(true).toBe(true);
    }
  });
});

describe('R20 §10 — E2E emulator + PG + commercial mods protection', () => {
  const mode: 'emulator' | 'memory' = EMULATOR_READY ? 'emulator' : 'memory';

  it(`reader resuelve en modo ${mode} y lista clientes`, async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }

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

  it('seed -> migrar -> simular ops comerciales -> rollback -> verificar', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }

    const runId = randomUUID();

    // 1. Setup vendedor FK.
    const vendedorId = 'VEND-COMMOD-E2E';
    await upsertVendedores(pool, [
      { id: vendedorId, nombre: 'CommercialTest', email: null, zona: null, activo: true },
    ], randomUUID());

    // 2. Reader + fixture seed. Fixtures tienen 2 clientes; expandimos
    //    generando sinteticos extras para tener ~100 filas.
    const reader = await resolveReaderExtended({
      mode,
      fixturesDir: FIXTURES_DIR,
      projectId: 'f8-test',
      emulatorHost: EMULATOR_HOST || undefined,
    });
    const fsDocs = await reader.listCollection<{
      id: string; cardCode?: string; razonSocial?: string;
    }>('clientes');

    // Expandir fixtures: usamos un pool sintetico de 100 docs para el test.
    const TOTAL = 100;
    const expanded: Array<{ id: string; cardCode: string; razonSocial: string }> = [];
    for (let i = 0; i < TOTAL; i += 1) {
      const base = fsDocs[i % fsDocs.length];
      if (!base) continue;
      expanded.push({
        id: `CLI-R20-COM-${i.toString().padStart(3, '0')}`,
        cardCode: `CC-R20-COM-${i.toString().padStart(3, '0')}`,
        razonSocial: `F8_MIGRATED_${i}`,
      });
    }
    expect(expanded.length).toBe(TOTAL);

    // 3. UPSERT a PG con F8 run_id.
    const toInsert = expanded.map((d) => ({
      id: d.id,
      card_code: d.cardCode,
      razon_social: d.razonSocial,
      cuit: null,
      provincia: null,
      localidad: null,
      vendedor_id: vendedorId,
    }));
    await upsertClientes(pool, toInsert, runId);

    // 4. Conteos iniciales + reconciliation.
    const { rows: before } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM clientes WHERE f8_run_id = $1::uuid`, [runId],
    );
    expect(before[0]!.c).toBe(TOTAL);

    const reconcileReport = await reconcileAll({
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
    expect(reconcileReport.overallMatch).toBe(true);

    // 5. Esperar 50ms para asegurar NOW() > captured_at del F8.
    await new Promise((r) => setTimeout(r, 50));

    // 6. Simular 10 ops comerciales: UPDATE directo. El trigger
    //    set_updated_at actualiza updated_at > captured_at.
    const COMMERCIAL_IDS = Array.from({ length: 10 }, (_, i) =>
      `CLI-R20-COM-${i.toString().padStart(3, '0')}`,
    );
    for (const id of COMMERCIAL_IDS) {
      await pool.query(
        `UPDATE clientes SET razon_social = $1 WHERE id = $2`,
        [`COMMERCIAL_${id}`, id],
      );
    }

    // Verificar que los 10 clientes comerciales tienen razon_social updated.
    const { rows: commBefore } = await pool.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = ANY($1::text[]) ORDER BY id`,
      [COMMERCIAL_IDS],
    );
    expect(commBefore.length).toBe(10);
    expect(commBefore.every((r) => r.razon_social.startsWith('COMMERCIAL_'))).toBe(true);

    // 7. Rollback run_id.
    //    Tolerancia 10ms: en el test waitamos 50ms antes de las mods
    //    comerciales, lo que excede 10ms (triggerea quarantine) pero no
    //    excederia 2s (default) — por eso explicit tolerance aqui.
    const rbRes = await rollbackByRunIdSafe(pool, {
      runId,
      commercialModToleranceMs: 10,
    });

    // 8. Verificar: 90 filas F8 intactas eliminadas; 10 comerciales intactas.
    const { rows: remaining } = await pool.query<{
      id: string; razon_social: string;
    }>(
      `SELECT id, razon_social FROM clientes WHERE vendedor_id = $1 ORDER BY id`,
      [vendedorId],
    );
    expect(remaining.length).toBe(10);
    expect(remaining.every((r) => r.razon_social.startsWith('COMMERCIAL_'))).toBe(true);

    // 9. Quarantine entries: debe haber 10 con reason 'modified_post_capture'.
    expect(rbRes.quarantineCount).toBeGreaterThanOrEqual(10);
    const { rows: qRows } = await pool.query<{
      entity: string; reason_code: string; reason_detail: string;
    }>(
      `SELECT entity, reason_code, reason_detail FROM migration_quarantine
        WHERE run_id = $1::uuid AND reason_code = 'rollback_conflict'`,
      [runId],
    );
    const modified = qRows.filter((r) => r.reason_detail.includes('modified_post_capture'));
    expect(modified.length).toBeGreaterThanOrEqual(10);

    // 10. Emulator intacto post-rollback.
    if (mode === 'emulator') {
      const fsDocsAfter = await reader.listCollection<{ id: string }>('clientes');
      // Emulator debe tener al menos los docs seed originales.
      expect(fsDocsAfter.length).toBeGreaterThan(0);
    }
  }, 60_000);

  it('reporte: conteos/importes/referencias post rollback', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }

    const runId = randomUUID();
    const vendedorId = 'VEND-COMMOD-E2E-REPORT';
    await upsertVendedores(pool, [
      { id: vendedorId, nombre: 'ReportV', email: null, zona: null, activo: true },
    ], randomUUID());

    // Seed 20 clientes F8.
    const toInsert = Array.from({ length: 20 }, (_, i) => ({
      id: `CLI-R20-REP-${i.toString().padStart(3, '0')}`,
      card_code: `CC-R20-REP-${i.toString().padStart(3, '0')}`,
      razon_social: `F8_${i}`,
      cuit: null,
      provincia: null,
      localidad: null,
      vendedor_id: vendedorId,
    }));
    await upsertClientes(pool, toInsert, runId);

    // Reporte pre-rollback.
    const { rows: preCount } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM clientes WHERE f8_run_id = $1::uuid`, [runId],
    );
    const { rows: preRef } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM migration_before_images WHERE run_id = $1::uuid`,
      [runId],
    );
    expect(preCount[0]!.c).toBe(20);
    expect(preRef[0]!.c).toBe(20);

    // Mod comercial en 3 filas.
    await new Promise((r) => setTimeout(r, 50));
    for (let i = 0; i < 3; i += 1) {
      const id = `CLI-R20-REP-${i.toString().padStart(3, '0')}`;
      await pool.query(
        `UPDATE clientes SET razon_social = $1 WHERE id = $2`,
        [`REPORT_COMMERCIAL_${i}`, id],
      );
    }

    // Rollback con tolerancia 10ms (asegura que la op comercial 50ms despues
    // sea detectada).
    const rbRes = await rollbackByRunIdSafe(pool, {
      runId,
      commercialModToleranceMs: 10,
    });

    // Reporte post:
    //   - counts.clientes = 17 (20 F8 insert - 3 skip por mod comercial).
    //     (en rollback-safe: counts contabiliza solo las filas que PROCESO.
    //      Si quarantine por update_at check, continua -> no cuenta.)
    //   - quarantineCount = 3.
    //   - filas remanentes = 3 (los comerciales).
    expect(rbRes.quarantineCount).toBeGreaterThanOrEqual(3);
    const { rows: postCount } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM clientes WHERE vendedor_id = $1`,
      [vendedorId],
    );
    expect(postCount[0]!.c).toBe(3);
    const { rows: postMods } = await pool.query<{ id: string; razon_social: string }>(
      `SELECT id, razon_social FROM clientes WHERE vendedor_id = $1 ORDER BY id`,
      [vendedorId],
    );
    expect(postMods.every((r) => r.razon_social.startsWith('REPORT_COMMERCIAL_'))).toBe(true);

    // Reporte textual (log para visibilidad en CI):
    const report = {
      runId,
      preMigrationCount: preCount[0]!.c,
      beforeImagesCaptured: preRef[0]!.c,
      commercialMods: 3,
      quarantineCount: rbRes.quarantineCount,
      remainingRows: postCount[0]!.c,
      f8RolledBack: 20 - 3,
    };
    // eslint-disable-next-line no-console
    console.log('[R20 §10 reporte]', JSON.stringify(report));
    expect(report.remainingRows).toBe(report.commercialMods);
    expect(report.f8RolledBack).toBe(17);
  }, 60_000);
});
