import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

/**
 * Runner de migraciones SQL puras.
 * Idempotente: usa tabla _migrations para tracking.
 *
 * Diseno intencionalmente minimal. Para flows mas complejos migrar
 * a node-pg-migrate o dbmate. Kysely tiene su propio migrator pero
 * SQL puro es mas portable y auditable para un entorno regulatorio.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', 'migrations');

async function ensureMigrationsTable(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS _migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

async function getApplied(pool: Pool): Promise<Set<string>> {
  const { rows } = await pool.query<{ name: string }>(
    'SELECT name FROM _migrations ORDER BY name ASC',
  );
  return new Set(rows.map((r) => r.name));
}

async function applyMigration(pool: Pool, name: string, sql: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('INSERT INTO _migrations(name) VALUES ($1)', [name]);
    await client.query('COMMIT');
    console.log(`[migrate] applied ${name}`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const pool = new Pool({
    host: process.env.POSTGRES_HOST ?? 'localhost',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
    user: process.env.POSTGRES_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
  });

  await ensureMigrationsTable(pool);
  const applied = await getApplied(pool);

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    if (applied.has(file)) {
      console.log(`[migrate] skip ${file} (already applied)`);
      continue;
    }
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    await applyMigration(pool, file, sql);
  }

  await pool.end();
  console.log('[migrate] done');
}

main().catch((err) => {
  console.error('[migrate] FAILED', err);
  process.exit(1);
});
