import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { Pool } from 'pg';

/**
 * Runner de migraciones SQL puras.
 * Idempotente: usa tabla _migrations para tracking.
 *
 * Diseno intencionalmente minimal. Para flows mas complejos migrar
 * a node-pg-migrate o dbmate. Kysely tiene su propio migrator pero
 * SQL puro es mas portable y auditable para un entorno regulatorio.
 *
 * R24 P1.D-i §A: checksum SHA256 persistido en _migrations.checksum.
 *   - Al aplicar: calcula sha256 del contenido .sql y lo guarda.
 *   - Al boot: verifica checksums guardados vs disco (logs WARNING
 *     ante mismatch; no bloquea por compat con 001-038 historicas
 *     que tienen checksum NULL).
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', 'migrations');

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

async function ensureMigrationsTable(pool: Pool): Promise<void> {
  // R24 P1.D-i §A: la tabla se crea con la columna checksum desde el inicio.
  // Si una DB legacy no tiene la columna (pre-040 historicos), el ADD COLUMN
  // IF NOT EXISTS defensivo la agrega sin romper. Esto evita el deadlock de
  // orden: el INSERT INTO _migrations(name, checksum) necesita la columna
  // ANTES de aplicar la 040 que la agrega.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS _migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      checksum TEXT NULL
    );
  `);
  await pool.query(`
    ALTER TABLE _migrations ADD COLUMN IF NOT EXISTS checksum TEXT NULL;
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

/**
 * Devuelve el set de migraciones aplicadas con su checksum guardado
 * (puede ser NULL para migraciones pre-040).
 *
 * Tolerante: si la columna `checksum` aun no existe (DB corriendo contra
 * migraciones viejas), hace fallback a SELECT solo `name` para no romper.
 */
export async function getApplied(pool: Pool): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>();
  try {
    const { rows } = await pool.query<{ name: string; checksum: string | null }>(
      'SELECT name, checksum FROM _migrations ORDER BY name ASC',
    );
    for (const r of rows) {
      result.set(r.name, r.checksum ?? null);
    }
  } catch (err) {
    // Fallback: pre-040 DB sin columna checksum.
    const code = (err as { code?: string } | null)?.code;
    if (code === '42703') {
      const { rows } = await pool.query<{ name: string }>(
        'SELECT name FROM _migrations ORDER BY name ASC',
      );
      for (const r of rows) {
        result.set(r.name, null);
      }
    } else {
      throw err;
    }
  }
  return result;
}

/**
 * Verifica checksums guardados (post-040) contra el contenido actual
 * del archivo en disco. Loguea WARNING por cada mismatch. No bloquea.
 *
 * Reglas:
 *   - checksum NULL en DB: pre-040 historica, SKIP (no backfilleamos).
 *   - checksum != disk sha256: WARNING ruidoso (drift detectado).
 *   - checksum == disk sha256: silencio (healthy).
 *   - archivo faltante en disco: WARNING (DB tiene migracion desconocida).
 */
export function verifyChecksums(
  applied: Map<string, string | null>,
  filesOnDisk: ReadonlyMap<string, string>,
): { warnings: string[] } {
  const warnings: string[] = [];
  for (const [name, storedChecksum] of applied.entries()) {
    if (storedChecksum === null) {
      // Pre-040: sin checksum, nada que verificar.
      continue;
    }
    const diskContent = filesOnDisk.get(name);
    if (diskContent === undefined) {
      const msg = `[migrate] WARNING: migracion ${name} aplicada en DB (checksum=${storedChecksum.slice(0, 12)}...) pero NO EXISTE en disco. Posible rename/delete sin coordinacion.`;
      console.warn(msg);
      warnings.push(msg);
      continue;
    }
    const diskChecksum = sha256Hex(diskContent);
    if (diskChecksum !== storedChecksum) {
      const msg = `[migrate] WARNING: CHECKSUM MISMATCH en ${name}. DB=${storedChecksum.slice(0, 12)}... DISK=${diskChecksum.slice(0, 12)}... El archivo fue modificado post-apply. No se bloquea el run, pero investigar drift.`;
      console.warn(msg);
      warnings.push(msg);
    }
  }
  return { warnings };
}

async function applyMigration(pool: Pool, name: string, sql: string): Promise<void> {
  const checksum = sha256Hex(sql);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql);
    // UPSERT para compat con el caso de re-apply manual en dev; en prod
    // getApplied filtra antes asi que esto es un INSERT limpio.
    await client.query(
      `INSERT INTO _migrations(name, checksum) VALUES ($1, $2)
       ON CONFLICT (name) DO UPDATE SET checksum = EXCLUDED.checksum
       WHERE _migrations.checksum IS DISTINCT FROM EXCLUDED.checksum`,
      [name, checksum],
    );
    await client.query('COMMIT');
    console.log(`[migrate] applied ${name} (sha256: ${checksum.slice(0, 12)}...)`);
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

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  // R24 §A: leer contenido de todos los archivos para comparar checksums.
  const filesOnDisk = new Map<string, string>();
  for (const f of files) {
    filesOnDisk.set(f, readFileSync(join(MIGRATIONS_DIR, f), 'utf8'));
  }

  const applied = await getApplied(pool);

  // Verificar drift ANTES de aplicar nuevas (no bloquea).
  verifyChecksums(applied, filesOnDisk);

  for (const file of files) {
    if (applied.has(file)) {
      console.log(`[migrate] skip ${file} (already applied)`);
      continue;
    }
    const sql = filesOnDisk.get(file);
    if (sql === undefined) continue;
    await applyMigration(pool, file, sql);
  }

  await pool.end();
  console.log('[migrate] done');
}

// Solo correr main() si el script se invoca directo (no en imports para tests).
const isDirectInvocation =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectInvocation) {
  main().catch((err) => {
    console.error('[migrate] FAILED', err);
    process.exit(1);
  });
}

export { applyMigration, sha256Hex, ensureMigrationsTable };
