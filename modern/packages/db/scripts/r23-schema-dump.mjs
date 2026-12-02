// R23 Frente C — dump esquema completo para análisis.
import { Pool } from 'pg';
const pool = new Pool({
  host: process.env.POSTGRES_HOST ?? '127.0.0.1',
  port: Number(process.env.POSTGRES_PORT ?? 5436),
  database: process.env.POSTGRES_DB ?? 'shimano_r23_test',
  user: process.env.POSTGRES_USER ?? 'postgres',
  password: process.env.POSTGRES_PASSWORD ?? 'r23_disposable_only',
});

async function q(title, sql) {
  console.log(`\n## ${title}`);
  console.log('```');
  const { rows } = await pool.query(sql);
  for (const r of rows) {
    const parts = Object.values(r).map(v => (v === null ? 'NULL' : String(v)));
    console.log(parts.join(' | '));
  }
  console.log('```');
}

try {
  await q('TABLAS CORE: columnas + nullable',
    `SELECT table_name, column_name, data_type || COALESCE('(' || character_maximum_length || ')', '') AS tipo, is_nullable
     FROM information_schema.columns
     WHERE table_schema='public'
       AND table_name IN ('clientes','vendedores','productos','pedidos','pedido_lineas','stock_asignado','waitlists','waitlist_items','backorder_items','repartos','reparto_items','users','notifications')
     ORDER BY table_name, ordinal_position`);
  await q('FKs',
    `SELECT conrelid::regclass::text AS tabla, pg_get_constraintdef(oid) AS fk
     FROM pg_constraint
     WHERE connamespace='public'::regnamespace AND contype='f' ORDER BY tabla`);
  await q('UNIQUE constraints',
    `SELECT conrelid::regclass::text AS tabla, conname, pg_get_constraintdef(oid) AS def
     FROM pg_constraint
     WHERE connamespace='public'::regnamespace AND contype='u' ORDER BY tabla`);
  await q('CHECKs',
    `SELECT conrelid::regclass::text AS tabla, conname, pg_get_constraintdef(oid) AS def
     FROM pg_constraint
     WHERE connamespace='public'::regnamespace AND contype='c' ORDER BY tabla`);
  await q('Vistas',
    `SELECT table_name, view_definition FROM information_schema.views WHERE table_schema='public' ORDER BY table_name`);
  await q('Tipos numericos (debe ser NUMERIC para dinero)',
    `SELECT table_name, column_name, data_type, numeric_precision, numeric_scale
     FROM information_schema.columns
     WHERE table_schema='public' AND data_type IN ('numeric','double precision','real')
     ORDER BY table_name, column_name`);
  await q('Tipos timestamp (TIMESTAMPTZ para tiempos)',
    `SELECT table_name, column_name, data_type
     FROM information_schema.columns
     WHERE table_schema='public' AND data_type LIKE '%time%'
     ORDER BY table_name, column_name`);
} finally {
  await pool.end();
}
