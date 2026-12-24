// R23 Frente C — introspección read-only del PG target.
// Uso: POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5435 POSTGRES_DB=shimano_r23_test
//      POSTGRES_USER=postgres POSTGRES_PASSWORD=r23_disposable_only
//      node packages/db/scripts/r23-inspect.mjs
import { Pool } from 'pg';

const pool = new Pool({
  host: process.env.POSTGRES_HOST ?? '127.0.0.1',
  port: Number(process.env.POSTGRES_PORT ?? 5435),
  database: process.env.POSTGRES_DB ?? 'shimano_r23_test',
  user: process.env.POSTGRES_USER ?? 'postgres',
  password: process.env.POSTGRES_PASSWORD ?? 'r23_disposable_only',
});

async function section(title, q) {
  console.log(`\n=== ${title} ===`);
  try {
    const { rows } = await pool.query(q);
    for (const r of rows) console.log(JSON.stringify(r));
    console.log(`(rows: ${rows.length})`);
  } catch (err) {
    console.log(`ERROR: ${err.message}`);
  }
}

try {
  await section('VERSION', 'SELECT version() AS v');
  await section('DATABASE', "SELECT current_database() AS db, pg_encoding_to_char(encoding) AS enc, datcollate FROM pg_database WHERE datname=current_database()");
  await section('MIGRATIONS APLICADAS', "SELECT name, applied_at FROM _migrations ORDER BY name");
  await section('TABLES PUBLIC', "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name");
  await section('VIEWS PUBLIC', "SELECT table_name FROM information_schema.views WHERE table_schema='public' ORDER BY table_name");
  await section('COLUMNS COUNT', "SELECT table_name, count(*) AS cols FROM information_schema.columns WHERE table_schema='public' GROUP BY table_name ORDER BY table_name");
  await section('PK FK UQ CONSTRAINTS', "SELECT conname, conrelid::regclass::text AS rel, contype FROM pg_constraint WHERE connamespace='public'::regnamespace AND contype IN ('p','f','u') ORDER BY rel, conname");
  await section('TRIGGERS', "SELECT tgname, tgrelid::regclass::text AS rel FROM pg_trigger WHERE tgisinternal=false ORDER BY rel, tgname");
  await section('INDEXES', "SELECT tablename, indexname FROM pg_indexes WHERE schemaname='public' ORDER BY tablename, indexname");
  await section('MBI R22 COLUMNS', "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='migration_before_images' ORDER BY ordinal_position");
  await section('MBI CHECK CONSTRAINTS', "SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='migration_before_images'::regclass AND contype='c'");
} finally {
  await pool.end();
}
