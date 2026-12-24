/**
 * R22 Frente C — Persistencia SQL verificada de Targets.
 *
 * Objetivo (R22 §7):
 *   - Verificar que POST/PUT/DELETE /targets persisten correctamente en PG.
 *   - NO aceptar fixture-mode como certificacion completa: cuando REQUIRE_PG=1
 *     se corre contra PG real y se hace SELECT directo a la tabla `targets`
 *     para verificar INSERT/UPDATE/DELETE.
 *   - En fixture-mode se cubre el camino en-memoria con asserts equivalentes
 *     (verify via GET al handler) — es la primera linea; el gate critico
 *     es PG.
 *
 * Pre-condicion para PG-mode:
 *   - REQUIRE_PG=1 en env.
 *   - PG16 corriendo con migraciones 001-017 aplicadas.
 *   - Seed de vendedor 'vendedor-1' (desde 002_seed_dev.sql).
 *
 * Coverage (R22 §7 "verificar persistencia SQL real"):
 *   1. POST /targets admin → row INSERTeado en `targets` (SELECT verifica
 *      vendedor_id + year + month + target_ars).
 *   2. PUT /targets/:v/:y/:m admin → row UPDATEado (target_ars cambia).
 *   3. DELETE /targets/:v/:y/:m admin → row removido (SELECT devuelve null).
 *   4. POST /targets reader → NO row INSERTeado (403, verify count == 0).
 *   5. PUT /targets reader → NO row UPDATEado (verify existing row intacto).
 *   6. DELETE /targets reader → NO row REMOVIDO (verify row sigue presente).
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import type { Pool as PgPool } from 'pg';
import { buildApp } from '../../src/app.js';
import { createTargetsRepository } from '../../src/repositories/targets.repository.js';
import { mintToken, bearer } from '../_helpers/jwt.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIG_DIR = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'packages',
  'db',
  'migrations',
);
const REQUIRE_PG = process.env.REQUIRE_PG === '1';

const adminToken = mintToken({
  role: 'admin',
  vendorKey: null,
  sub: 'r22c-persist-admin',
});
const readerToken = mintToken({
  role: 'reader',
  vendorKey: null,
  sub: 'r22c-persist-reader',
});

type App = ReturnType<typeof buildApp>;

// ---------------------------------------------------------------
// R24 P9 — Fixture-mode fue eliminado para targets (fallback !db ahora
// tira error). Estos tests se skipean por default; para correrlos pone
// REQUIRE_PG=1 y revisa el bloque PG-mode mas abajo.
// ---------------------------------------------------------------
describe.skip('R22 Frente C — Targets persist fixture-mode (REMOVIDO en R24 P9)', () => {
  let app: App;

  beforeEach(() => {
    app = buildApp();
  });

  it('admin POST /targets 201 + payload body = contrato persist (fixture)', async () => {
    const res = await app.request('/targets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-persist-fx',
        periodo: '2027-05',
        montoMeta: 7_654_321,
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      vendedorId: string;
      year: number;
      month: number;
      targetArs: number;
    };
    expect(body.vendedorId).toBe('vendedor-persist-fx');
    expect(body.year).toBe(2027);
    expect(body.month).toBe(4);
    expect(body.targetArs).toBe(7_654_321);
  });

  it('reader POST /targets 403 → NO body de success (fixture)', async () => {
    const res = await app.request('/targets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(readerToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-persist-fx',
        periodo: '2027-05',
        montoMeta: 1,
      }),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as {
      error: string;
      vendedorId?: unknown;
      targetArs?: unknown;
    };
    expect(body.error).toBe('forbidden');
    // Guard: 403 body NUNCA debe contener target payload (data leak).
    expect(body.vendedorId).toBeUndefined();
    expect(body.targetArs).toBeUndefined();
  });

  it('reader PUT /targets/:v/:y/:m 403 → NO afecta persistencia (fixture)', async () => {
    // Semilla admin.
    const seedRes = await app.request(
      '/targets/vendedor-persist-fx/2027/3',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...bearer(adminToken),
        },
        body: JSON.stringify({
          targetByFamily: { REEL: 500_000, CANAS: null, LINEAS: null },
          targetVisitas: null,
          updatedBy: 'admin-seed',
          updatedByEmail: null,
        }),
      },
    );
    expect(seedRes.status).toBe(200);

    // Reader intenta sobreescribir.
    const putRes = await app.request('/targets/vendedor-persist-fx/2027/3', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...bearer(readerToken),
      },
      body: JSON.stringify({
        targetByFamily: { REEL: 999_999_999, CANAS: null, LINEAS: null },
        targetVisitas: null,
        updatedBy: 'reader-trying',
        updatedByEmail: null,
      }),
    });
    expect(putRes.status).toBe(403);
  });
});

// ---------------------------------------------------------------
// PG-mode: skipea si REQUIRE_PG != 1.
// ---------------------------------------------------------------
const describePg = REQUIRE_PG ? describe : describe.skip;

describePg('R22 Frente C — Targets persist PG real (SELECT verify)', () => {
  let db: Kysely<Database>;
  let pool: PgPool;
  let app: App;
  // Repo con db real para SELECT directo (verificacion defense-in-depth
  // mas alla del handler).
  let repo: ReturnType<typeof createTargetsRepository>;

  beforeAll(async () => {
    const { Pool } = await import('pg');
    const { createDb } = await import('@shimano/db');
    pool = new Pool({
      host: process.env.POSTGRES_HOST ?? 'localhost',
      port: Number(process.env.POSTGRES_PORT ?? 5432),
      database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
      user: process.env.POSTGRES_USER ?? 'postgres',
      password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
    });
    const files = readdirSync(MIG_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const f of files) {
      const sql = readFileSync(join(MIG_DIR, f), 'utf8');
      await pool.query(sql).catch((err: Error) => {
        // Migraciones son idempotentes; skippear error esperado ("already exists")
        // sin logear para no polucionar el output de vitest.
        void err;
      });
    }
    db = createDb({
      host: process.env.POSTGRES_HOST ?? 'localhost',
      port: Number(process.env.POSTGRES_PORT ?? 5432),
      database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
      user: process.env.POSTGRES_USER ?? 'postgres',
      password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
    });
    repo = createTargetsRepository({ db });
  }, 60_000);

  afterAll(async () => {
    if (db) await db.destroy();
    if (pool) await pool.end();
  });

  beforeEach(async () => {
    // Limpia filas de test (preservando vendedores del seed).
    await pool.query(
      `DELETE FROM targets WHERE vendedor_id LIKE 'vendedor-r22c-%'`,
    );
    app = buildApp();
  });

  // ================================================================
  // 1. POST /targets admin → SELECT verifica row en PG.
  // ================================================================
  it('PG: admin POST /targets → row persistido (SELECT verify)', async () => {
    // Pre-condicion: no existe row.
    const before = await pool.query(
      `SELECT * FROM targets WHERE vendedor_id = $1 AND year = $2 AND month = $3`,
      ['vendedor-r22c-persist', 2027, 5],
    );
    expect(before.rowCount).toBe(0);

    const res = await app.request('/targets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-r22c-persist',
        periodo: '2027-06',
        montoMeta: 12_345_678,
      }),
    });
    expect(res.status).toBe(201);

    // SELECT directo contra PG.
    const after = await pool.query(
      `SELECT vendedor_id, year, month, target_ars, target_reel
         FROM targets
         WHERE vendedor_id = $1 AND year = $2 AND month = $3`,
      ['vendedor-r22c-persist', 2027, 5],
    );
    expect(after.rowCount).toBe(1);
    const row = after.rows[0] as {
      vendedor_id: string;
      year: number;
      month: number;
      target_ars: string;
      target_reel: string | null;
    };
    expect(row.vendedor_id).toBe('vendedor-r22c-persist');
    expect(row.year).toBe(2027);
    expect(row.month).toBe(5);
    expect(Number(row.target_ars)).toBe(12_345_678);
    expect(Number(row.target_reel)).toBe(12_345_678); // POST mapea a REEL.
  });

  // ================================================================
  // 2. PUT /targets/:v/:y/:m admin → row UPDATEado (SELECT verify).
  // ================================================================
  it('PG: admin PUT /targets → target_ars UPDATEado (SELECT verify)', async () => {
    // Seed via repo (deterministico).
    await repo.upsertTarget('vendedor-r22c-persist', {
      year: 2027,
      month: 4,
      targetByFamily: { REEL: 100_000, CANAS: 50_000, LINEAS: 25_000 },
      targetArs: 175_000,
      targetVisitas: 10,
      updatedBy: 'seed',
      updatedByEmail: null,
    });

    const res = await app.request('/targets/vendedor-r22c-persist/2027/4', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify({
        targetByFamily: { REEL: 2_000_000, CANAS: null, LINEAS: null },
        targetVisitas: 30,
        updatedBy: 'admin-put',
        updatedByEmail: null,
      }),
    });
    expect(res.status).toBe(200);

    const after = await pool.query(
      `SELECT target_ars, target_reel, target_canas, target_lineas, target_visitas, updated_by
         FROM targets
         WHERE vendedor_id = $1 AND year = $2 AND month = $3`,
      ['vendedor-r22c-persist', 2027, 4],
    );
    expect(after.rowCount).toBe(1);
    const row = after.rows[0] as {
      target_ars: string;
      target_reel: string | null;
      target_canas: string | null;
      target_lineas: string | null;
      target_visitas: number | null;
      updated_by: string | null;
    };
    expect(Number(row.target_ars)).toBe(2_000_000);
    expect(Number(row.target_reel)).toBe(2_000_000);
    expect(row.target_canas).toBeNull();
    expect(row.target_lineas).toBeNull();
    expect(row.target_visitas).toBe(30);
    expect(row.updated_by).toBe('admin-put');
  });

  // ================================================================
  // 3. DELETE admin (payload empty via PUT equivalente) → row REMOVIDO.
  // ================================================================
  it('PG: admin DELETE /targets → row removido (SELECT verify)', async () => {
    await repo.upsertTarget('vendedor-r22c-persist', {
      year: 2027,
      month: 3,
      targetByFamily: { REEL: 100, CANAS: null, LINEAS: null },
      targetArs: 100,
      targetVisitas: null,
      updatedBy: 'seed',
      updatedByEmail: null,
    });

    // Pre: existe.
    const pre = await pool.query(
      `SELECT 1 FROM targets WHERE vendedor_id = $1 AND year = $2 AND month = $3`,
      ['vendedor-r22c-persist', 2027, 3],
    );
    expect(pre.rowCount).toBe(1);

    const res = await app.request('/targets/vendedor-r22c-persist/2027/3', {
      method: 'DELETE',
      headers: bearer(adminToken),
    });
    expect(res.status).toBe(200);

    const post = await pool.query(
      `SELECT 1 FROM targets WHERE vendedor_id = $1 AND year = $2 AND month = $3`,
      ['vendedor-r22c-persist', 2027, 3],
    );
    expect(post.rowCount).toBe(0);
  });

  // ================================================================
  // 4. POST reader → NO row INSERTeado (negative persist).
  // ================================================================
  it('PG: reader POST /targets 403 → count(*) permanece 0', async () => {
    const res = await app.request('/targets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(readerToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-r22c-persist-neg',
        periodo: '2027-07',
        montoMeta: 999_999,
      }),
    });
    expect(res.status).toBe(403);

    const after = await pool.query(
      `SELECT count(*)::int AS n FROM targets WHERE vendedor_id = $1`,
      ['vendedor-r22c-persist-neg'],
    );
    const row = after.rows[0] as { n: number };
    expect(row.n).toBe(0);
  });

  // ================================================================
  // 5. PUT reader sobre row existente → NO cambia (negative persist).
  // ================================================================
  it('PG: reader PUT /targets 403 → row existente intacto', async () => {
    await repo.upsertTarget('vendedor-r22c-persist', {
      year: 2027,
      month: 2,
      targetByFamily: { REEL: 500, CANAS: null, LINEAS: null },
      targetArs: 500,
      targetVisitas: null,
      updatedBy: 'seed-reader-neg',
      updatedByEmail: null,
    });

    const res = await app.request('/targets/vendedor-r22c-persist/2027/2', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...bearer(readerToken) },
      body: JSON.stringify({
        targetByFamily: { REEL: 999_999_999, CANAS: null, LINEAS: null },
        targetVisitas: null,
        updatedBy: 'reader-trying',
        updatedByEmail: null,
      }),
    });
    expect(res.status).toBe(403);

    // Row NO fue modificado.
    const after = await pool.query(
      `SELECT target_ars, updated_by FROM targets WHERE vendedor_id = $1 AND year = $2 AND month = $3`,
      ['vendedor-r22c-persist', 2027, 2],
    );
    expect(after.rowCount).toBe(1);
    const row = after.rows[0] as { target_ars: string; updated_by: string | null };
    expect(Number(row.target_ars)).toBe(500);
    expect(row.updated_by).toBe('seed-reader-neg');
  });

  // ================================================================
  // 6. DELETE reader sobre row existente → NO elimina (negative persist).
  // ================================================================
  it('PG: reader DELETE /targets 403 → row sigue presente', async () => {
    await repo.upsertTarget('vendedor-r22c-persist', {
      year: 2027,
      month: 1,
      targetByFamily: { REEL: 123, CANAS: null, LINEAS: null },
      targetArs: 123,
      targetVisitas: null,
      updatedBy: 'seed-delete-neg',
      updatedByEmail: null,
    });

    const res = await app.request('/targets/vendedor-r22c-persist/2027/1', {
      method: 'DELETE',
      headers: bearer(readerToken),
    });
    expect(res.status).toBe(403);

    const after = await pool.query(
      `SELECT 1 FROM targets WHERE vendedor_id = $1 AND year = $2 AND month = $3`,
      ['vendedor-r22c-persist', 2027, 1],
    );
    expect(after.rowCount).toBe(1);
  });
});
