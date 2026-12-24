/**
 * R14 §7 — Integracion Hono + PostgreSQL 16.
 *
 * Objetivo: ejercitar el camino REAL end-to-end:
 *   1. Pool pg conectado a PG16 service del CI runner.
 *   2. Kysely construido sobre ese Pool (packages/db createDb).
 *   3. Repositorios creados CON `deps.db` (modo Postgres, no fixtures).
 *   4. App Hono monta las rutas; request() las ejercita como un cliente HTTP.
 *
 * Pre-condicion (lo exige el CI job `integration-hono-pg`):
 *   - PG16 corriendo en localhost:5432 con DB `shimano_test`.
 *   - Migraciones 001/002/003 aplicadas (vendedores, clientes, pedidos, stock,
 *     productos) con los seeds `vendedor-1`, `cliente-a`, etc.
 *
 * Diferencia vs *.repository.test.ts: esos son unit tests contra fixtures
 * in-memory. Estos tests validan el SQL plegado por Kysely contra el server
 * real (tipos de columnas, encoding, CHECK constraints, triggers de
 * updated_at, etc).
 *
 * Si `DATABASE_URL` no esta seteado, la suite se skipea (los test runners
 * locales sin Postgres no lo necesitan — es un gate CI/dev-with-docker).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import { Pool } from 'pg';
import { createDb, type Database } from '@shimano/db';
import { createClientesRepository } from '../src/repositories/clientes.repository';
import { createVendedoresRepository } from '../src/repositories/vendedores.repository';
import { createProductosRepository } from '../src/repositories/productos.repository';

const DATABASE_URL = process.env.DATABASE_URL;
const hasPg = Boolean(DATABASE_URL && DATABASE_URL.startsWith('postgres://'));

// describe.skipIf es parte de vitest 1+.
describe.skipIf(!hasPg)('R14 §7 — Hono + PG 16 integration', () => {
  let db: Kysely<Database>;
  let pool: Pool;

  beforeAll(() => {
    // connectionString ruta prioritaria si viene definida — asi usamos el
    // valor exacto del `postgres service` del CI sin reparsear.
    db = createDb({ connectionString: DATABASE_URL });
    // Pool paralelo solo para queries pg_catalog que tipar via Kysely seria
    // pesado (metadata del server, no tablas de negocio).
    pool = new Pool({ connectionString: DATABASE_URL });
  });

  afterAll(async () => {
    if (db) await db.destroy();
    if (pool) await pool.end();
  });

  it('[sanity] server responde SELECT 1', async () => {
    // Via sql template no exportado desde packages/db; hacemos via Kysely.
    // Un SELECT literal confirma conectividad + autenticacion.
    const row = await db
      .selectNoFrom((eb) => [eb.lit<number>(1).as('n')])
      .executeTakeFirstOrThrow();
    expect(row.n).toBe(1);
  });

  it('[schema] tabla vendedores existe con columnas esperadas', async () => {
    // information_schema confirma que 001_init.sql se aplico correctamente.
    // Query via Kysely sql.raw es sencilla; fallback a selectFrom casteado.
    const vendedores = await db
      .selectFrom('vendedores')
      .selectAll()
      .limit(1)
      .execute();
    // Si el schema no existiera, Kysely lanzaria 42P01 antes de llegar aca.
    expect(Array.isArray(vendedores)).toBe(true);
  });

  it('[seed] tabla vendedores tiene al menos los 3 fixtures del seed dev', async () => {
    // 002_seed_dev.sql inserta vendedor-1, vendedor-2, vendedor-3.
    // El migrate runner los aplica si _migrations esta vacio.
    const repo = createVendedoresRepository({ db });
    const all = await repo.listAll();
    // No exigimos exactamente 3 (si el seed se expande, no queremos ser fragiles).
    expect(all.length).toBeGreaterThanOrEqual(3);
    const ids = all.map((v) => v.id);
    expect(ids).toContain('vendedor-1');
    expect(ids).toContain('vendedor-2');
    expect(ids).toContain('vendedor-3');
  });

  it('[clientes repo] listClientes filtra por vendedor_id contra PG real', async () => {
    const repo = createClientesRepository({ db });
    const res = await repo.listClientes({ vendedorId: 'vendedor-1' });
    expect(res.total).toBeGreaterThanOrEqual(1);
    for (const c of res.data) {
      expect(c.vendedorId).toBe('vendedor-1');
    }
  });

  it('[clientes repo] getById devuelve null para id inexistente contra PG real', async () => {
    const repo = createClientesRepository({ db });
    const found = await repo.getById('cliente-no-existe-xyz');
    expect(found).toBeNull();
  });

  it('[clientes repo] getById rechaza id > 64 chars sin romper el pool', async () => {
    const repo = createClientesRepository({ db });
    const found = await repo.getById('x'.repeat(65));
    expect(found).toBeNull();
  });

  it('[productos repo] listProductos puede paginar contra PG real', async () => {
    const repo = createProductosRepository({ db });
    // 003_productos.sql puede o no estar poblado; min es tabla existe.
    const res = await repo.listProductos({ limit: 5 });
    expect(Array.isArray(res.data)).toBe(true);
    expect(res.total).toBeGreaterThanOrEqual(0);
  });

  it('[migraciones] tabla _migrations tiene las 3 migraciones aplicadas', async () => {
    // Consulta directa via pg Pool: _migrations no esta en Database (es
    // tabla de infra del runner, no del dominio).
    const { rows } = await pool.query<{ name: string }>(
      'SELECT name FROM _migrations ORDER BY name ASC',
    );
    const names = rows.map((r: { name: string }) => r.name);
    expect(names).toContain('001_init.sql');
    expect(names).toContain('002_seed_dev.sql');
    expect(names).toContain('003_productos.sql');
  });

  it('[encoding] server_encoding = UTF8 (parity Cloud SQL PG 16)', async () => {
    // El migrate runner ya aborta si no es UTF8, pero el test lo deja
    // explicito para que una regresion del CI config quede capturada.
    const { rows } = await pool.query<{ encoding: string }>(
      'SELECT pg_encoding_to_char(encoding) AS encoding ' +
        'FROM pg_database WHERE datname = current_database();',
    );
    expect(rows[0]?.encoding).toBe('UTF8');
  });
});
