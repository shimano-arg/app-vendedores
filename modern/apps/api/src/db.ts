import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import { createDb } from '@shimano/db';
import { env } from './env.js';

/**
 * R24 P7 — Singleton de Kysely<Database> opcional para las rutas Hono.
 *
 * - Si `USE_PG=true`: instancia pool + Kysely usando POSTGRES_* o DATABASE_URL.
 * - Si `USE_PG=false` (default): devuelve `undefined`. Los repos caen en modo
 *   fixture (comportamiento previo, tests unitarios sin DB).
 *
 * Patron pensado para mantener la compatibilidad con los tests
 * `app.request('/clientes')` que no setean USE_PG y esperan fixtures, mientras
 * que `pnpm dev` con `USE_PG=true` sirve datos reales del seed P6 (11.400 filas).
 */

let cached: Kysely<Database> | undefined;

export function getDb(): Kysely<Database> | undefined {
  if (!env.USE_PG) return undefined;
  if (cached) return cached;

  const opts = env.DATABASE_URL
    ? { connectionString: env.DATABASE_URL }
    : {
        host: env.POSTGRES_HOST,
        port: env.POSTGRES_PORT,
        database: env.POSTGRES_DB,
        user: env.POSTGRES_USER,
        password: env.POSTGRES_PASSWORD,
      };

  cached = createDb(opts);
  return cached;
}

/**
 * Para los tests que quieran forzar un pool externo (ej. embedded-postgres
 * en integration). No se usa en runtime normal.
 */
export function setDbForTesting(db: Kysely<Database> | undefined): void {
  cached = db;
}
