/**
 * pg-cert-migrate-pipelines.ts — R18 §5 verification.
 *
 * Verifica "Migración desde base vacía Y desde esquema anterior":
 *
 *   Pipeline 1 (FULL):
 *     - DROP DATABASE pipeline1 → CREATE → aplicar 001-032 → snapshot schema.
 *
 *   Pipeline 2 (INCREMENTAL):
 *     - DROP DATABASE pipeline2 → CREATE → aplicar 001-020 → aplicar
 *       021-032 incremental → snapshot schema.
 *
 * Luego compara los dos snapshots (tablas, columnas, constraints) y
 * emite el delta. Expected: delta = cero.
 *
 * Uso:
 *   POSTGRES_PORT=5439 pnpm --filter @shimano/db tsx scripts/pg-cert-migrate-pipelines.ts
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool, Client } from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIG = join(__dirname, '..', 'migrations');

const HOST = process.env.POSTGRES_HOST ?? 'localhost';
const PORT = Number(process.env.POSTGRES_PORT ?? 5432);
const USER = process.env.POSTGRES_USER ?? 'postgres';
const PASSWORD = process.env.POSTGRES_PASSWORD ?? 'change_me_local_only';

type Snapshot = {
  tables: string[];
  columns: { table: string; name: string; type: string; nullable: string }[];
  constraints: { table: string; name: string; type: string }[];
  indexes: { table: string; name: string }[];
};

async function recreateDb(name: string): Promise<void> {
  const admin = new Client({ host: HOST, port: PORT, database: 'postgres', user: USER, password: PASSWORD });
  await admin.connect();
  try {
    await admin.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()",
      [name],
    );
    await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
}

async function applyFiles(dbName: string, files: string[]): Promise<void> {
  const pool = new Pool({ host: HOST, port: PORT, database: dbName, user: USER, password: PASSWORD });
  try {
    for (const f of files) {
      const sql = readFileSync(join(MIG, f), 'utf8');
      await pool.query(sql);
    }
  } finally {
    await pool.end();
  }
}

async function snapshot(dbName: string): Promise<Snapshot> {
  const pool = new Pool({ host: HOST, port: PORT, database: dbName, user: USER, password: PASSWORD });
  try {
    const t = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema='public' AND table_type='BASE TABLE'
       ORDER BY table_name`,
    );
    const c = await pool.query<{ table: string; name: string; type: string; nullable: string }>(
      `SELECT table_name AS "table", column_name AS name, data_type AS type, is_nullable AS nullable
       FROM information_schema.columns
       WHERE table_schema='public'
       ORDER BY table_name, column_name`,
    );
    const cons = await pool.query<{ table: string; name: string; type: string }>(
      `SELECT table_name AS "table", constraint_name AS name, constraint_type AS type
       FROM information_schema.table_constraints
       WHERE constraint_schema='public' AND constraint_type<>'CHECK'
       ORDER BY table_name, constraint_name`,
    );
    const idx = await pool.query<{ table: string; name: string }>(
      `SELECT tablename AS "table", indexname AS name FROM pg_indexes
       WHERE schemaname='public' ORDER BY tablename, indexname`,
    );
    return {
      tables: t.rows.map((r) => r.table_name),
      columns: c.rows,
      constraints: cons.rows,
      indexes: idx.rows,
    };
  } finally {
    await pool.end();
  }
}

function diffArrays<T>(a: T[], b: T[], key: (x: T) => string): { onlyA: T[]; onlyB: T[] } {
  const aMap = new Map(a.map((x) => [key(x), x] as const));
  const bMap = new Map(b.map((x) => [key(x), x] as const));
  const onlyA: T[] = [];
  const onlyB: T[] = [];
  for (const [k, v] of aMap) if (!bMap.has(k)) onlyA.push(v);
  for (const [k, v] of bMap) if (!aMap.has(k)) onlyB.push(v);
  return { onlyA, onlyB };
}

async function main(): Promise<void> {
  const all = readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort();
  const pre = all.filter((f) => /^0(0[0-9]|1[0-9]|20)_/.test(f));
  const post = all.filter((f) => /^0(2[1-9]|3[0-2])_/.test(f));
  console.log('[pipelines] pre (001-020) files:', pre.length);
  console.log('[pipelines] post (021-032) files:', post.length);
  console.log('[pipelines] total files:', all.length);

  // --- Pipeline 1: base vacía → aplicar TODO.
  await recreateDb('pipeline1_full');
  await applyFiles('pipeline1_full', all);
  const snap1 = await snapshot('pipeline1_full');

  // --- Pipeline 2: base vacía → pre → post incremental.
  await recreateDb('pipeline2_incr');
  await applyFiles('pipeline2_incr', pre);
  const snapMid = await snapshot('pipeline2_incr');
  await applyFiles('pipeline2_incr', post);
  const snap2 = await snapshot('pipeline2_incr');

  const tDiff = diffArrays(snap1.tables, snap2.tables, (x) => x);
  const cDiff = diffArrays(snap1.columns, snap2.columns, (x) => `${x.table}.${x.name}`);
  const consDiff = diffArrays(
    snap1.constraints,
    snap2.constraints,
    (x) => `${x.table}:${x.name}:${x.type}`,
  );
  const iDiff = diffArrays(snap1.indexes, snap2.indexes, (x) => `${x.table}:${x.name}`);

  const report = {
    script: 'pg-cert-migrate-pipelines',
    pipeline1_full: {
      tables: snap1.tables.length,
      columns: snap1.columns.length,
      constraints_non_check: snap1.constraints.length,
      indexes: snap1.indexes.length,
    },
    pipeline2_incremental: {
      tables_after_020: snapMid.tables.length,
      tables_after_032: snap2.tables.length,
      columns: snap2.columns.length,
      constraints_non_check: snap2.constraints.length,
      indexes: snap2.indexes.length,
    },
    delta_full_vs_incremental: {
      tables_only_in_full: tDiff.onlyA.length,
      tables_only_in_incremental: tDiff.onlyB.length,
      columns_only_in_full: cDiff.onlyA.length,
      columns_only_in_incremental: cDiff.onlyB.length,
      constraints_only_in_full: consDiff.onlyA.length,
      constraints_only_in_incremental: consDiff.onlyB.length,
      indexes_only_in_full: iDiff.onlyA.length,
      indexes_only_in_incremental: iDiff.onlyB.length,
    },
    equal: tDiff.onlyA.length + tDiff.onlyB.length +
           cDiff.onlyA.length + cDiff.onlyB.length +
           consDiff.onlyA.length + consDiff.onlyB.length +
           iDiff.onlyA.length + iDiff.onlyB.length === 0,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.equal) {
    console.error('[pipelines] SCHEMA DELTA DETECTED — pipelines diverge');
    // Dump breakdowns to aid diagnosis.
    console.error('tables_only_in_full', tDiff.onlyA);
    console.error('tables_only_in_incremental', tDiff.onlyB);
    console.error('columns_only_in_full (first 5)', cDiff.onlyA.slice(0, 5));
    console.error('columns_only_in_incremental (first 5)', cDiff.onlyB.slice(0, 5));
    process.exit(2);
  }
}

main().catch((err) => {
  console.error('[pipelines] FAILED', err);
  process.exit(1);
});
