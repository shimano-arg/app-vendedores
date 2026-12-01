/**
 * R19 Frente D — Setup unificado para tests de integracion PG.
 *
 * Reemplaza el `beforeAll` ad-hoc de:
 *   - r17_frente_a_integration.test.ts  (aplicaba 001-N + re-aplicaba 021-N)
 *   - r18_frente_e_pg_cert_integration.test.ts (aplicaba todo si !clientes)
 *
 * Problema R17 (observado): si la DB ya tiene schema (porque CI corrio
 * `pnpm migrate` antes), re-aplicar los .sql fallaba en el primer
 * `CREATE TRIGGER ...` (PG 16 no soporta `IF NOT EXISTS` en triggers).
 * R18 Frente E mitigo con un check `clientes IS NOT NULL` pero no resolvia
 * el caso completo: si alguien corria el test despues de migrate, saltaba
 * directo a tests (ok); si corria antes de migrate, aplicaba 001-N una vez
 * (ok); si corria la suite 2 veces en la misma DB, fallaba.
 *
 * Diseno R19:
 *   - `setupCleanSchema(pool)` hace DROP SCHEMA public CASCADE + CREATE
 *     SCHEMA public y aplica migraciones de cero. Idempotente garantizado.
 *   - Tracker `_migrations` se recrea limpio (lo borra el DROP SCHEMA).
 *   - `REQUIRE_PG=1` enforce: si env NO esta seteado, `requirePgEnv()`
 *     tira. Sin silent skip.
 *   - Se exporta `pgPoolFromEnv()` para no duplicar el constructor Pool.
 *
 * Uso en tests:
 *     import { pgPoolFromEnv, setupCleanSchema, requirePgEnv } from './db-setup';
 *     requirePgEnv();
 *     const pool = pgPoolFromEnv();
 *     await setupCleanSchema(pool);
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool as PgPool } from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = join(__dirname, '..', 'migrations');

/**
 * Enforce REQUIRE_PG=1. En CI Frente D el workflow
 * `.github/workflows/modern-pg-assertions.yml` lo setea. Tests locales
 * sin PG DEBEN setear REQUIRE_PG explicitamente o usar describe.skip.
 *
 * Diferencia R18: antes, REQUIRE_PG unset -> describe.skip() silent.
 * Ahora: los tests PG-cert DEBEN correr con REQUIRE_PG=1. El describe.skip
 * local sigue siendo valido, pero el workflow CI dedicado tira si falta.
 */
export function requirePgEnv(): void {
  if (process.env.REQUIRE_PG !== '1') {
    throw new Error(
      '[db-setup] REQUIRE_PG=1 es obligatorio para correr PG assertions. ' +
        'Si estas local sin PG, usa `describe.skip` manual; en CI el workflow ' +
        'modern-pg-assertions.yml lo exporta. NO hay silent skip.',
    );
  }
}

/**
 * Factory Pool desde env vars estandar. Replica el patron de
 * r18_frente_e_pg_cert_integration.test.ts.beforeAll.
 */
export function pgPoolFromEnv(): PgPool {
  // Import dinamico para no requerir `pg` cuando REQUIRE_PG != 1 y el test
  // esta describe.skip() a nivel modulo.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Pool } = require('pg') as typeof import('pg');
  return new Pool({
    host: process.env.POSTGRES_HOST ?? 'localhost',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: process.env.POSTGRES_DB ?? 'shimano_test',
    user: process.env.POSTGRES_USER ?? 'postgres',
    // NOTA: password debe venir del env, nunca hardcodear. Default
    // intencionalmente generico (CI se seta en el workflow).
    password: process.env.POSTGRES_PASSWORD ?? 'postgres',
  });
}

/**
 * DROP + CREATE schema public + aplica todas las .sql en orden.
 *
 * Por que DROP SCHEMA (y no TRUNCATE):
 *   - TRUNCATE no borra triggers, functions, policies, tipos, extensions.
 *   - CREATE TRIGGER no soporta IF NOT EXISTS: aplicar migraciones dos
 *     veces sobre la misma base genera `ERROR: trigger "xxx" already exists`.
 *   - DROP SCHEMA ... CASCADE borra TODO y permite empezar limpio.
 *   - DROP + CREATE es la unica forma 100% idempotente sin editar las 32
 *     migraciones .sql (eso lo rompe produccion Cloud SQL, donde NO queremos
 *     re-crear). El reset es solo para el entorno de test aislado.
 *
 * Tabla `_migrations` del migrate.ts legacy: queda borrada por el DROP y
 * no se re-crea aqui (los tests no la necesitan; el migrate runner la
 * recrea cuando corresponde). Si un test necesita el tracker, debe
 * invocar el migrate.ts directamente, no este helper.
 */
export async function setupCleanSchema(pool: PgPool): Promise<void> {
  // 1. Drop + recreate schema public (CASCADE borra todo).
  //    Mantener search_path por si el role no es superuser.
  await pool.query('DROP SCHEMA IF EXISTS public CASCADE');
  await pool.query('CREATE SCHEMA public');
  await pool.query('GRANT ALL ON SCHEMA public TO postgres');
  await pool.query('GRANT ALL ON SCHEMA public TO public');

  // 2. Re-crear extensions requeridas por 001_init.sql (uuid-ossp,
  //    pg_trgm, pgcrypto). Son CREATE EXTENSION IF NOT EXISTS, asi que el
  //    migrate.sql los re-crea idempotentemente — pero los seteamos aqui
  //    por si el primer .sql del dir empieza directo con CREATE TABLE.
  await pool.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
  await pool.query('CREATE EXTENSION IF NOT EXISTS "pg_trgm"');
  await pool.query('CREATE EXTENSION IF NOT EXISTS "pgcrypto"');

  // 3. Aplicar migraciones en orden alfabetico (mismo que migrate.ts).
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const f of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
    try {
      await pool.query(sql);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`[db-setup] migracion ${f} fallo: ${msg}`);
    }
  }
}

/**
 * Semilla minima de vendedor sentinel para tests que necesitan una
 * referencia FK estable. Replica el patron R18.
 */
export async function seedSentinelVendor(pool: PgPool): Promise<void> {
  await pool.query(
    `INSERT INTO vendedores (id, nombre) VALUES ('V-R19-TEST','V R19 Test')
     ON CONFLICT (id) DO NOTHING`,
  );
}
