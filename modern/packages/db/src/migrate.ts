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

/**
 * Chequea encoding + version del cluster target. R12 §9: aborta si el
 * server_encoding no es UTF8 (parity con Cloud SQL PG 16). Imprime version
 * + encoding + collate/ctype en el log para auditabilidad.
 *
 * Se consulta `pg_database` (no `pg_settings`) porque es la fuente
 * autoritativa de encoding/collate per-database — pg_settings refleja la
 * sesion actual y puede no coincidir con el default de la DB.
 */
async function assertServerContract(pool: Pool): Promise<void> {
  const { rows: ver } = await pool.query<{ version: string }>('SELECT version();');
  const { rows: db } = await pool.query<{
    encoding: string;
    datcollate: string;
    datctype: string;
  }>(
    "SELECT pg_encoding_to_char(encoding) AS encoding, datcollate, datctype " +
      'FROM pg_database WHERE datname = current_database();',
  );
  const encoding = db[0]?.encoding ?? 'unknown';
  const collate = db[0]?.datcollate ?? 'unknown';
  const ctype = db[0]?.datctype ?? 'unknown';
  console.log(`[migrate] server: ${ver[0]?.version ?? 'unknown'}`);
  console.log(`[migrate] encoding=${encoding} datcollate=${collate} datctype=${ctype}`);
  if (encoding !== 'UTF8') {
    throw new Error(
      `[migrate] encoding='${encoding}' != 'UTF8'. Target Cloud SQL PG 16 es UTF8. ` +
        'Borra el datadir local y re-inicializa con initdbFlags=["--encoding=UTF8","--locale=C"].',
    );
  }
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

  await assertServerContract(pool);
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
