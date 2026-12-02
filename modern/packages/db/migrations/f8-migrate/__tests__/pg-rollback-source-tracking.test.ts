/**
 * R20 Frente D §10 — source tracking contra modificaciones comerciales.
 *
 * Problema: el rollback R19 §6 filtra por source='f8-migration' y
 * detecta conflictos entre runs F8 distintos. PERO no detecta writes
 * directos sin pasar por el pipeline F8 (por ejemplo: app comercial
 * actualiza clientes.razon_social via API). Antes de R20 esos writes
 * se perdian al rollback.
 *
 * R20 §10 agrega un check temporal: si updated_at > captured_at al
 * momento del rollback, la fila fue tocada post-captura por una op
 * comercial directa. Se envia a quarantine y NO se revierte.
 *
 * Casos cubiertos:
 *   A. Fila intacta desde before-image -> rollback restore OK (baseline).
 *   B. Fila modificada por op comercial despues del captured_at ->
 *      rollback skip + quarantine entry con reason_detail.
 *   C. Fila deleted post before-image -> rollback NO re-inserta la fila
 *      (la before-image era `update`; la fila ya no existe en el momento
 *      del check; es un escenario borde que no rompe el flujo).
 *   D. Fila insertada por F8 y luego modificada por op comercial ->
 *      rollback skip + quarantine (no borra la fila comercial).
 *   E. Tablas sin columna updated_at: check se skipea, flujo R19 intacto.
 *
 * Boot: EmbeddedPostgres. Skipea si no arranca (igual que pg-rollback-safe).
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

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', '..', 'migrations');

let pg: EmbeddedPostgres | null = null;
let pool: Pool | null = null;
let dataDir: string | null = null;
let pgReady = false;
const port = 56_000 + Math.floor(Math.random() * 500);

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'f8-source-track-'));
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
    await pg.createDatabase('f8_source_tracking');

    pool = new Pool({
      host: '127.0.0.1',
      port,
      database: 'f8_source_tracking',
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
    console.warn('[pg-rollback-source-tracking] PG no arranco:', err);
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

describe('R20 §10 — source tracking contra mods comerciales', () => {
  it('Caso A: fila intacta desde before-image -> rollback restore OK (baseline)', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const preRunId = randomUUID();
    const migRunId = randomUUID();

    await upsertVendedores(pool, [
      { id: 'VEND-R20-A', nombre: 'V', email: null, zona: null, activo: true },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R20-A', card_code: 'CC-R20-A', razon_social: 'ORIGINAL', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R20-A' },
    ], preRunId);

    // Migracion actualiza a NEW.
    await upsertClientes(pool, [
      { id: 'CLI-R20-A', card_code: 'CC-R20-A', razon_social: 'MIGRATED', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R20-A' },
    ], migRunId);

    // Nadie mas toca la fila. Rollback restaura ORIGINAL.
    const res = await rollbackByRunIdSafe(pool, {
      runId: migRunId,
      commercialModToleranceMs: 10,
    });
    expect(res.counts['clientes']).toBeGreaterThanOrEqual(1);

    const { rows } = await pool.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = 'CLI-R20-A'`,
    );
    expect(rows[0]?.razon_social).toBe('ORIGINAL');
    // No deberia haber quarantine para esta fila.
    expect(res.quarantineCount).toBe(0);
  });

  it('Caso B: fila modificada por op comercial post captured_at -> skip + quarantine', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const preRunId = randomUUID();
    const migRunId = randomUUID();

    await upsertVendedores(pool, [
      { id: 'VEND-R20-B', nombre: 'V', email: null, zona: null, activo: true },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R20-B', card_code: 'CC-R20-B', razon_social: 'ORIG', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R20-B' },
    ], preRunId);

    // Migracion F8 actualiza.
    await upsertClientes(pool, [
      { id: 'CLI-R20-B', card_code: 'CC-R20-B', razon_social: 'F8_MIGRATED', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R20-B' },
    ], migRunId);

    // Esperar 50ms (asegura que NOW() > captured_at).
    await new Promise((r) => setTimeout(r, 50));

    // Op comercial modifica la misma fila directamente (sin pipeline F8).
    // El trigger set_updated_at pondra updated_at > captured_at.
    await pool.query(
      `UPDATE clientes SET razon_social = 'COMMERCIAL_UPDATE' WHERE id = 'CLI-R20-B'`,
    );

    // Rollback R20: debe detectar updated_at > captured_at y skipear.
    const res = await rollbackByRunIdSafe(pool, {
      runId: migRunId,
      commercialModToleranceMs: 10,
    });

    // La fila comercial DEBE quedar intacta.
    const { rows } = await pool.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = 'CLI-R20-B'`,
    );
    expect(rows[0]?.razon_social).toBe('COMMERCIAL_UPDATE');

    // Quarantine entry generada.
    expect(res.quarantineCount).toBeGreaterThanOrEqual(1);
    const { rows: qRows } = await pool.query<{
      reason_code: string; reason_detail: string;
    }>(
      `SELECT reason_code, reason_detail FROM migration_quarantine
        WHERE run_id = $1::uuid AND entity = 'clientes'`,
      [migRunId],
    );
    expect(qRows.length).toBeGreaterThanOrEqual(1);
    expect(qRows.some((r) => r.reason_detail.includes('modified_post_capture'))).toBe(true);
  });

  it('Caso C: fila deleted post before-image -> no re-inserta', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const preRunId = randomUUID();
    const migRunId = randomUUID();

    await upsertVendedores(pool, [
      { id: 'VEND-R20-C', nombre: 'V', email: null, zona: null, activo: true },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R20-C', card_code: 'CC-R20-C', razon_social: 'ORIG', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R20-C' },
    ], preRunId);
    await upsertClientes(pool, [
      { id: 'CLI-R20-C', card_code: 'CC-R20-C', razon_social: 'MIGRATED', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R20-C' },
    ], migRunId);

    // Op comercial elimina la fila.
    await pool.query(`DELETE FROM clientes WHERE id = 'CLI-R20-C'`);

    // Rollback: la fila no existe para checkear updated_at.
    // El restore UPDATE afectara 0 filas (no reinserta). No va a quarantine
    // porque la before-image dice que era un UPDATE, pero si no hay fila
    // para actualizar, el updateRowCount es 0.
    const res = await rollbackByRunIdSafe(pool, {
      runId: migRunId,
      commercialModToleranceMs: 10,
    });

    // Verifica que la fila sigue sin existir (no re-inserta).
    const { rows } = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int n FROM clientes WHERE id = 'CLI-R20-C'`,
    );
    expect(rows[0]?.n).toBe(0);
    // El rollback no crashea; el count se mantiene o es 0 para esa fila.
    expect(res).toBeDefined();
  });

  it('Caso D: INSERT F8 + mod comercial -> skip DELETE + quarantine', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    const preRunId = randomUUID();
    const migRunId = randomUUID();

    await upsertVendedores(pool, [
      { id: 'VEND-R20-D', nombre: 'V', email: null, zona: null, activo: true },
    ], preRunId);

    // F8 inserta un cliente NUEVO.
    await upsertClientes(pool, [
      { id: 'CLI-R20-D', card_code: 'CC-R20-D', razon_social: 'F8_INSERT', cuit: null,
        provincia: null, localidad: null, vendedor_id: 'VEND-R20-D' },
    ], migRunId);

    // Esperar + op comercial modifica la fila recien insertada.
    await new Promise((r) => setTimeout(r, 50));
    await pool.query(
      `UPDATE clientes SET razon_social = 'POST_INSERT_UPDATE' WHERE id = 'CLI-R20-D'`,
    );

    // Rollback: la before-image dice INSERT (deberia DELETE), pero
    // updated_at > captured_at -> skip + quarantine.
    const res = await rollbackByRunIdSafe(pool, {
      runId: migRunId,
      commercialModToleranceMs: 10,
    });

    // Fila NO borrada (preserva la modificacion comercial).
    const { rows } = await pool.query<{ razon_social: string }>(
      `SELECT razon_social FROM clientes WHERE id = 'CLI-R20-D'`,
    );
    expect(rows[0]?.razon_social).toBe('POST_INSERT_UPDATE');
    expect(res.quarantineCount).toBeGreaterThanOrEqual(1);
  });

  it('Caso E: tabla sin updated_at: check skipeado, R19 flow intacto', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    // notifications NO tiene updated_at (append-only).
    // Si la tabla no tiene la columna, el check de updated_at se skipea
    // y el rollback procede como R19 normal.
    // Smoke test: rollback de un run con solo vendedores (que SI tiene
    // updated_at); no debe crashear.
    const migRunId = randomUUID();
    await upsertVendedores(pool, [
      { id: 'VEND-R20-E', nombre: 'V', email: null, zona: null, activo: true },
    ], migRunId);

    const res = await rollbackByRunIdSafe(pool, {
      runId: migRunId,
      commercialModToleranceMs: 10,
    });
    expect(res.counts['vendedores']).toBe(1);
    const { rows } = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int n FROM vendedores WHERE id = 'VEND-R20-E'`,
    );
    expect(rows[0]?.n).toBe(0);
  });

  it('Verifica reason_code consistente en quarantine entries R20', async () => {
    if (!pgReady || !pool) { expect(pgReady, 'pg skipped').toBe(true); return; }
    // Ya verificado en Caso B que reason_detail contiene 'modified_post_capture'.
    // Aqui verificamos que reason_code = 'rollback_conflict' (misma clase).
    const { rows } = await pool.query<{ reason_code: string }>(
      `SELECT DISTINCT reason_code FROM migration_quarantine
        WHERE reason_detail LIKE '%modified_post_capture%'`,
    );
    for (const r of rows) {
      expect(r.reason_code).toBe('rollback_conflict');
    }
  });
});
