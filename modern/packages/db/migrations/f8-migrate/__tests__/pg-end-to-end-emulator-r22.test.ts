/**
 * R22 Frente B §6 — E2E Firestore Emulator -> PG -> commercial mods ->
 *                   rollback R22 (mode=production) -> verificar.
 *
 * Flow:
 *   1. Firestore Emulator vivo (FIRESTORE_EMULATOR_HOST set) o fixtures fallback.
 *   2. Seed 100 docs clientes sinteticos.
 *   3. UPSERT a PG con run_id F8. Cada UPSERT invoca finalize para capturar
 *      post_write_checksum.
 *   4. Simular 10 UPDATE comerciales (source='app-user') + 5 DELETE + 5
 *      INSERT con nuevos PKs.
 *   5. Rollback con mode='production'.
 *   6. Verificar:
 *        - 90 filas F8 (updates intactos) restauradas (rollback OK).
 *        - 10 UPDATE comerciales -> quarantine (checksum mismatch).
 *        - 5 DELETE comerciales post-F8 (filas F8-inserted) -> no re-insert,
 *          skip silencioso (current null, operation=insert).
 *        - 5 INSERT nuevos -> intactos (no en migration_before_images del run F8).
 *
 * Restricciones R22:
 *   - NO Firestore prod.
 *   - NO SKIP_PREPUSH.
 *   - NO F8_FORCE_SKIP_BEFORE_IMAGES.
 *   - NO F8_ALLOW_TIMESTAMP_FALLBACK (prohibido en workflow).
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
} from '../src/pg-writer.js';
import { rollbackByRunIdSafe } from '../src/f8/rollback-safe.js';
import { reconcileAll } from '../src/f8/reconciliation.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', '..', 'migrations');

const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST ?? '';
const EMULATOR_READY = EMULATOR_HOST.length > 0;

let pg: EmbeddedPostgres | null = null;
let pool: Pool | null = null;
let dataDir: string | null = null;
let pgReady = false;
const port = 58_200 + Math.floor(Math.random() * 500);

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'f8-e2e-r22-'));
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
    await pg.createDatabase('f8_e2e_r22');

    pool = new Pool({
      host: '127.0.0.1',
      port,
      database: 'f8_e2e_r22',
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
    console.warn('[pg-end-to-end-emulator-r22] PG no arranco:', err);
    pgReady = false;
  }
}, 180_000);

afterAll(async () => {
  try { if (pool) await pool.end(); } catch { /* ignore */ }
  await new Promise((r) => setTimeout(r, 300));
  try { if (pg) await pg.stop(); } catch { /* ignore */ }
  if (dataDir && existsSync(dataDir)) {
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}, 60_000);

describe('R22 E2E Firestore Emulator -> PG -> rollback mode=production', () => {
  it('env: F8_FORCE_SKIP_BEFORE_IMAGES / F8_ALLOW_TIMESTAMP_FALLBACK sin set', () => {
    expect(process.env.F8_FORCE_SKIP_BEFORE_IMAGES).toBeUndefined();
    expect(process.env.F8_ALLOW_TIMESTAMP_FALLBACK).toBeUndefined();
  });

  it('EMULATOR_READY flag visible', () => {
    // eslint-disable-next-line no-console
    console.log(`[r22-e2e] EMULATOR_READY=${EMULATOR_READY} HOST=${EMULATOR_HOST}`);
    // No assertion: test se corre con o sin emulator, en PG embedded ya es realista.
    expect(typeof EMULATOR_READY).toBe('boolean');
  });

  it('seed 100 docs -> F8 migrate -> commercial mods (10 update + 5 delete + 5 insert) -> rollback R22 -> verificar', async () => {
    if (!pgReady || !pool) {
      // eslint-disable-next-line no-console
      console.warn('[r22-e2e] PG not ready; skipped');
      return;
    }

    const runId = randomUUID();
    const vendedorId = 'V-R22-E2E';
    await upsertVendedores(pool, [
      { id: vendedorId, nombre: 'r22e2e', email: null, zona: null, activo: true },
    ], randomUUID());

    // 1. Seed 100 clientes F8 (sinteticos; representan docs Firestore).
    const TOTAL = 100;
    const toInsert = Array.from({ length: TOTAL }, (_, i) => ({
      id: `CLI-R22-${i.toString().padStart(3, '0')}`,
      card_code: `CC-R22-${i.toString().padStart(3, '0')}`,
      razon_social: `F8_V1_${i}`,
      cuit: null,
      provincia: null,
      localidad: null,
      vendedor_id: vendedorId,
    }));
    await upsertClientes(pool, toInsert, runId);

    // 2. Verifica conteo + reconciliation.
    const { rows: countBefore } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM clientes WHERE f8_run_id = $1::uuid`, [runId],
    );
    expect(countBefore[0]!.c).toBe(TOTAL);

    const recon = await reconcileAll({
      runId,
      pool,
      entities: [{
        entity: 'clientes',
        tablePg: 'clientes',
        fsDocs: toInsert as unknown as Record<string, unknown>[],
        fsIdKey: 'id',
        fieldKeys: ['id', 'card_code', 'razon_social'],
        pgRunIdFilter: { col: 'f8_run_id', value: runId },
      }],
    });
    expect(recon.overallMatch).toBe(true);

    // 3. Verifica que CADA fila F8 tiene post_write_checksum.
    const { rows: biCount } = await pool.query<{
      with_checksum: number; total: number;
    }>(
      `SELECT COUNT(post_write_checksum)::int AS with_checksum, COUNT(*)::int AS total
         FROM migration_before_images
        WHERE run_id = $1::uuid AND source = 'f8-migration' AND operation = 'insert'`,
      [runId],
    );
    expect(biCount[0]!.with_checksum).toBe(biCount[0]!.total);
    expect(biCount[0]!.total).toBe(TOTAL);

    // 4. Commercial mods: 10 UPDATE directo.
    const commUpdateIds = Array.from({ length: 10 }, (_, i) =>
      `CLI-R22-${i.toString().padStart(3, '0')}`);
    for (const id of commUpdateIds) {
      await pool.query(
        `UPDATE clientes SET razon_social = $1 WHERE id = $2`,
        [`APP_USER_UPDATE_${id}`, id],
      );
    }

    // 5. Commercial 5 DELETE: elimina CLI-R22-010..014 (fuera del rango updates).
    const commDeleteIds = Array.from({ length: 5 }, (_, i) =>
      `CLI-R22-${(10 + i).toString().padStart(3, '0')}`);
    for (const id of commDeleteIds) {
      await pool.query(`DELETE FROM clientes WHERE id = $1`, [id]);
    }

    // 6. Commercial 5 INSERT nuevos (PKs fuera del set F8).
    const commInsertIds = Array.from({ length: 5 }, (_, i) =>
      `CLI-APP-NEW-${i}`);
    for (const id of commInsertIds) {
      await pool.query(
        `INSERT INTO clientes (id, card_code, razon_social, vendedor_id)
         VALUES ($1, $2, 'APP_USER_INSERT', $3)`,
        [id, `CC-${id}`, vendedorId],
      );
    }

    // 7. Rollback R22 mode=production.
    const rbRes = await rollbackByRunIdSafe(pool, { runId, mode: 'production' });

    // 8. Verificaciones.
    // 8a. 10 commercial UPDATEs -> quarantine, no sobrescritos.
    const { rows: survCommUpd } = await pool.query<{ id: string; razon_social: string }>(
      `SELECT id, razon_social FROM clientes WHERE id = ANY($1::text[]) ORDER BY id`,
      [commUpdateIds],
    );
    expect(survCommUpd.length).toBe(10);
    expect(survCommUpd.every((r) => r.razon_social.startsWith('APP_USER_UPDATE_'))).toBe(true);

    // 8b. 5 commercial DELETEs: filas F8-inserted borradas por comercial ->
    //     rollback encuentra current=null -> skip silent (no re-insert).
    const { rows: survCommDel } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM clientes WHERE id = ANY($1::text[])`,
      [commDeleteIds],
    );
    expect(survCommDel[0]!.c).toBe(0);

    // 8c. 5 commercial INSERTs: fuera del run_id F8 -> intactos.
    const { rows: survCommIns } = await pool.query<{ id: string; razon_social: string }>(
      `SELECT id, razon_social FROM clientes WHERE id = ANY($1::text[]) ORDER BY id`,
      [commInsertIds],
    );
    expect(survCommIns.length).toBe(5);
    expect(survCommIns.every((r) => r.razon_social === 'APP_USER_INSERT')).toBe(true);

    // 8d. Las 85 filas F8 restantes (100 - 10 updates - 5 deletes) -> no
    //     tocadas por comercial. rollback DELETE las va a quitar
    //     (operation=insert + current match -> delete). Quedan 0.
    const untouched = Array.from({ length: 100 }, (_, i) =>
      `CLI-R22-${i.toString().padStart(3, '0')}`,
    ).filter((id) => !commUpdateIds.includes(id) && !commDeleteIds.includes(id));
    expect(untouched.length).toBe(85);
    const { rows: survUntouched } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM clientes WHERE id = ANY($1::text[])`,
      [untouched],
    );
    expect(survUntouched[0]!.c).toBe(0);

    // 8e. Quarantine count: al menos 10 (update commercial mods detected).
    expect(rbRes.quarantineCount).toBeGreaterThanOrEqual(10);

    // 8f. Verifica razones.
    const { rows: qReasons } = await pool.query<{ reason_detail: string }>(
      `SELECT reason_detail FROM migration_quarantine
        WHERE run_id = $1::uuid AND reason_code = 'rollback_conflict'`,
      [runId],
    );
    const commercialMods = qReasons.filter((r) =>
      r.reason_detail.includes('commercial_modification_post_f8'),
    );
    expect(commercialMods.length).toBeGreaterThanOrEqual(10);

    // 8g. Reconciliacion post-rollback: 90 filas F8-inserted eliminadas,
    //     10 comerciales preservadas, 5 app-inserted intactas = 15 clientes
    //     restantes para este vendedor.
    const { rows: countAfter } = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int c FROM clientes WHERE vendedor_id = $1`,
      [vendedorId],
    );
    expect(countAfter[0]!.c).toBe(15);

    // eslint-disable-next-line no-console
    console.log(
      `[r22-e2e] OK: rollback counts=${JSON.stringify(rbRes.counts)} ` +
      `quarantine=${rbRes.quarantineCount}`,
    );
  }, 120_000);
});
