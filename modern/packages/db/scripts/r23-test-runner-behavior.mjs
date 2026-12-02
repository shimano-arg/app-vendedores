// R23 Frente C — test comportamiento del runner:
// (a) checksum drift NO detectado (runner identifica por nombre, no por hash)
// (b) rollback transaccional (fallo mid-migration → BEGIN...ROLLBACK)
// (c) 2 archivos prefix 004 — orden de aplicación
// (d) migration_before_images shape R22
// (e) CHECK constraints enforcement
// Uso: POSTGRES_* + node scripts/r23-test-runner-behavior.mjs
import { Pool } from 'pg';
const pool = new Pool({
  host: process.env.POSTGRES_HOST ?? '127.0.0.1',
  port: Number(process.env.POSTGRES_PORT ?? 5436),
  database: process.env.POSTGRES_DB ?? 'shimano_r23_test',
  user: process.env.POSTGRES_USER ?? 'postgres',
  password: process.env.POSTGRES_PASSWORD ?? 'r23_disposable_only',
});

async function test1_checksumDriftNotDetected() {
  console.log('\n=== TEST 1: Runner behavior with modified applied migration ===');
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM _migrations WHERE name='001_init.sql'");
  console.log('row in _migrations for 001:', rows[0].n);
  const { rows: schema } = await pool.query(
    "SELECT column_name, data_type FROM information_schema.columns WHERE table_name='_migrations' ORDER BY ordinal_position"
  );
  console.log('schema _migrations:', JSON.stringify(schema));
  console.log('CONCLUSION: runner SIN checksum. Drift histórico NO detectado.');
}

async function test2_transactionalRollback() {
  console.log('\n=== TEST 2: Transactional rollback on migration failure ===');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('CREATE TABLE r23_tx_test (id INT)');
    await client.query('INSERT INTO r23_tx_test VALUES (1)');
    try {
      await client.query('SELECT 1/0');
    } catch (e) {
      await client.query('ROLLBACK');
      console.log('rollback OK, error capturado:', e.message.substring(0, 60));
    }
    const { rows } = await client.query(
      "SELECT 1 FROM information_schema.tables WHERE table_name='r23_tx_test'"
    );
    console.log('r23_tx_test visible after rollback:', rows.length, '(expected 0)');
  } finally {
    client.release();
  }
}

async function test3_004filesOrder() {
  console.log('\n=== TEST 3: Dos archivos con prefijo 004 — orden de aplicación ===');
  const { rows } = await pool.query(
    "SELECT name, applied_at FROM _migrations WHERE name LIKE '004%' ORDER BY applied_at"
  );
  for (const r of rows) console.log(JSON.stringify(r));
  console.log('CONCLUSION: sort lexicográfico — "004_f8_legacy_ids.sql" < "004_users.sql"');
}

async function test4_postWriteChecksumShape() {
  console.log('\n=== TEST 4: migration_before_images (R22 §6) shape ===');
  const { rows: cols } = await pool.query(
    "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name='migration_before_images' ORDER BY ordinal_position"
  );
  for (const c of cols) console.log(' ', JSON.stringify(c));
}

async function test5_mbiCheckInsertFlow() {
  console.log('\n=== TEST 5: CHECK constraints enforcement ===');
  const client = await pool.connect();
  const runId = '11111111-1111-1111-1111-111111111111';
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO migration_before_images (run_id, table_name, pk_json, before_state, operation, source)
       VALUES ($1, 'clientes', '{"pk":"TEST1"}', NULL, 'insert', 'f8-migration')`,
      [runId],
    );
    console.log('OK insert (op=insert, pre NULL)');
    await client.query('ROLLBACK');
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO migration_before_images (run_id, table_name, pk_json, before_state, operation, source, pre_write_row_json, post_write_checksum)
         VALUES ($1, 'clientes', '{"pk":"TEST2"}', '{"a":1}', 'delete', 'f8-migration', '{"a":1}', 'abc0000000000000000000000000000000000000000000000000000000000000')`,
        [runId],
      );
      console.log('FAIL: op=delete + post_checksum NOT NULL deberia haber fallado');
    } catch (e) {
      console.log('OK: CHECK rechaza delete + post_checksum NOT NULL ->', (e.constraint || e.message).substring(0, 80));
    }
    await client.query('ROLLBACK');
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO migration_before_images (run_id, table_name, pk_json, before_state, operation, source, pre_write_row_json, post_write_checksum)
         VALUES ($1, 'clientes', '{"pk":"TEST3"}', NULL, 'update', 'f8-migration', NULL, 'f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1')`,
        [runId],
      );
      console.log('FAIL: op=update + pre NULL deberia haber fallado');
    } catch (e) {
      console.log('OK: CHECK rechaza update + pre NULL ->', (e.constraint || e.message).substring(0, 80));
    }
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
}

try {
  await test1_checksumDriftNotDetected();
  await test2_transactionalRollback();
  await test3_004filesOrder();
  await test4_postWriteChecksumShape();
  await test5_mbiCheckInsertFlow();
} finally {
  await pool.end();
}
