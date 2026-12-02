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
 * R21 §8 + R22 Frente D — Identificación POSITIVA de base de test.
 *
 * R22 agrega 5 capas acumulativas (ver inline). Si cualquiera falla
 * el helper lanza una excepción explícita `assertTestDatabaseSafety:
 * refused;` antes de tocar la base de datos.
 *
 * Reemplaza los chequeos únicamente negativos de R21 (NO -prod, NO run.app)
 * por una whitelist positiva de pattern de URL, env opt-in explícito y
 * nombre de DB esperado configurable. Ver `DEFAULT_TEST_DB_URL_PATTERN`.
 */
/**
 * Pattern whitelist default: urls permitidas para setupCleanSchema.
 *   - Usuario: postgres o shimano_app.
 *   - Host: 127.0.0.1 / localhost / ::1 / embedded.
 *   - Puerto: opcional (default 5432 o random 4-5 digitos para embedded).
 *   - DB name: prefijos shimano_ y f8_ exclusivamente.
 *
 * Override via env `TEST_DATABASE_URL_PATTERN` para QA/staging controlado.
 */
const DEFAULT_TEST_DB_URL_PATTERN =
  '^postgres://(postgres|shimano_app):[^@]*@(127\\.0\\.0\\.1|localhost|::1|embedded)(:5432|:\\d{4,5})?/(shimano_vendedores|shimano_vendedores_test|shimano_vendedores_dev|shimano_test|shimano_f8_test|f8_[a-z_]+)(\\b|$)';

export function assertTestDatabaseSafety(): void {
  const errors: string[] = [];

  // Capa 1: TEST_DB_AUTHORIZED=1 opt-in explícito.
  // En CI, el workflow modern-pg-assertions.yml setea esta flag.
  // Local, el dev debe setear a conciencia. Sin esto -> block.
  const authorized = process.env.TEST_DB_AUTHORIZED === '1';
  if (!authorized) {
    errors.push(
      `TEST_DB_AUTHORIZED!=1. Opt-in explícito requerido. ` +
        `Setear TEST_DB_AUTHORIZED=1 para autorizar DROP SCHEMA.`,
    );
  }

  // Capa 2: NODE_ENV legítimo.
  const nodeEnv = process.env.NODE_ENV ?? '';
  const legitimateEnvs = new Set(['test', 'development']);
  if (!legitimateEnvs.has(nodeEnv)) {
    errors.push(
      `NODE_ENV='${nodeEnv}' no permitido. Debe ser 'test' o 'development'.`,
    );
  }

  // Capa 3: pattern URL whitelist positivo.
  const dbUrl =
    process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  if (!dbUrl) {
    errors.push(
      `DATABASE_URL/TEST_DATABASE_URL no seteado. URL explícita requerida ` +
        `para validar pattern whitelist.`,
    );
  } else {
    const rawPattern =
      process.env.TEST_DATABASE_URL_PATTERN ?? DEFAULT_TEST_DB_URL_PATTERN;
    let urlOk = false;
    try {
      const re = new RegExp(rawPattern, 'i');
      urlOk = re.test(dbUrl);
    } catch (patternErr) {
      errors.push(
        `TEST_DATABASE_URL_PATTERN invalido como regex: ` +
          `${(patternErr as Error).message}`,
      );
    }
    if (!urlOk) {
      // Redactar credenciales en el log.
      const redacted = dbUrl.replace(/:[^@/\s]+@/, ':<redacted>@');
      errors.push(
        `DATABASE_URL no matchea pattern whitelist. ` +
          `url='${redacted}' pattern='${rawPattern}'.`,
      );
    }
  }

  // Capa 4: EXPECTED_TEST_DB_NAME opcional pin exacto.
  const expectedDb = process.env.EXPECTED_TEST_DB_NAME ?? '';
  if (expectedDb && dbUrl) {
    const pathMatch = /\/([a-zA-Z0-9_-]+)(\?|$)/.exec(dbUrl);
    const actualDb = pathMatch?.[1] ?? '';
    if (actualDb !== expectedDb) {
      errors.push(
        `DB name='${actualDb}' no coincide con EXPECTED_TEST_DB_NAME='${expectedDb}'.`,
      );
    }
  }

  // Capa 5: guard cloud-prod negativa (herencia R21 §8).
  const host = (process.env.POSTGRES_HOST ?? '').toLowerCase();
  const dbUrlLc = dbUrl.toLowerCase();
  const target = `${host} ${dbUrlLc}`;
  const cloudProdPattern =
    /\.run\.app\b|\.gcp\.|\.amazonaws\.|\bcloudsql\b|\.azure\.|\.googleapis\.com\b/i;
  if (cloudProdPattern.test(target)) {
    errors.push(
      `Host/URL matchea pattern cloud-prod — prohibido.`,
    );
  }

  const projectId = (
    process.env.GCLOUD_PROJECT ??
    process.env.GCP_PROJECT ??
    process.env.FIREBASE_PROJECT_ID ??
    ''
  ).toLowerCase();
  if (/-prod\b|-production\b/i.test(projectId)) {
    errors.push(
      `GCP project-id parece productivo: '${projectId}'.`,
    );
  }

  if (errors.length > 0) {
    const detail = errors.map((e) => `  - ${e}`).join('\n');
    throw new Error(
      `assertTestDatabaseSafety: refused;\n${detail}`,
    );
  }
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
 * R21 §8: antes de cualquier DROP, llamamos `assertTestDatabaseSafety()`
 * para refusar ejecución contra bases no desechables. Si la protección
 * falla, el throw interrumpe antes de tocar la DB.
 *
 * Tabla `_migrations` del migrate.ts legacy: queda borrada por el DROP y
 * no se re-crea aqui (los tests no la necesitan; el migrate runner la
 * recrea cuando corresponde). Si un test necesita el tracker, debe
 * invocar el migrate.ts directamente, no este helper.
 */
export async function setupCleanSchema(pool: PgPool): Promise<void> {
  // R21 §8: barrera preventiva. Aborta antes de tocar la base si no es
  // la base desechable de test.
  assertTestDatabaseSafety();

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
