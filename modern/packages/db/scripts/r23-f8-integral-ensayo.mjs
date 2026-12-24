// R23 Frente C §8 — ensayo integral F8 sintético sobre PG disposable.
// Cubre: clientes, pedidos, pedido_lineas, stock_asignado, waitlists,
// backorder_items, targets, users, productos, vendedores + migration_before_images.
// Datos 100% sintéticos: CLI-R23-* / V-R23-* / SKU-R23-* / pedido_ids UUID aleatorios.
import { Pool } from 'pg';
import { randomUUID, createHash } from 'node:crypto';

const pool = new Pool({
  host: process.env.POSTGRES_HOST ?? '127.0.0.1',
  port: Number(process.env.POSTGRES_PORT ?? 5436),
  database: process.env.POSTGRES_DB ?? 'shimano_r23_test',
  user: process.env.POSTGRES_USER ?? 'postgres',
  password: process.env.POSTGRES_PASSWORD ?? 'r23_disposable_only',
});

const results = {};
function checkpoint(name, pass, detail) {
  results[name] = { pass, detail };
  console.log(`[${pass ? 'OK' : 'FAIL'}] ${name}: ${detail}`);
}

function sha256json(obj) {
  const sorted = (o) => {
    if (o === null || typeof o !== 'object') return o;
    if (Array.isArray(o)) return o.map(sorted);
    return Object.keys(o).sort().reduce((acc, k) => (acc[k] = sorted(o[k]), acc), {});
  };
  return createHash('sha256').update(JSON.stringify(sorted(obj))).digest('hex');
}

async function cleanupSynthetic() {
  await pool.query("DELETE FROM reparto_items WHERE stock_asignado_id IN (SELECT id FROM stock_asignado WHERE pedido_id IN (SELECT id FROM pedidos WHERE vendedor_id='V-R23-INT'))");
  await pool.query("DELETE FROM repartos WHERE ruta LIKE 'R23-%'");
  await pool.query("DELETE FROM stock_asignado WHERE pedido_id IN (SELECT id FROM pedidos WHERE vendedor_id='V-R23-INT')");
  await pool.query("DELETE FROM backorder_items WHERE pedido_id IN (SELECT id FROM pedidos WHERE vendedor_id='V-R23-INT')");
  await pool.query("DELETE FROM waitlist_items WHERE waitlist_id IN (SELECT id FROM waitlists WHERE vendedor_id='V-R23-INT')");
  await pool.query("DELETE FROM waitlists WHERE vendedor_id='V-R23-INT'");
  await pool.query("DELETE FROM pedido_lineas WHERE pedido_id IN (SELECT id FROM pedidos WHERE vendedor_id='V-R23-INT')");
  await pool.query("DELETE FROM pedidos WHERE vendedor_id='V-R23-INT'");
  await pool.query("DELETE FROM clientes WHERE id LIKE 'CLI-R23-%'");
  await pool.query("DELETE FROM users WHERE uid LIKE 'U-R23-%'");
  await pool.query("DELETE FROM targets WHERE vendedor_id='V-R23-INT'");
  await pool.query("DELETE FROM vendedores WHERE id='V-R23-INT'");
  await pool.query("DELETE FROM productos WHERE sku LIKE 'SKU-R23-%'");
  await pool.query("DELETE FROM migration_before_images WHERE source='f8-r23-test'");
}

async function setup() {
  await pool.query(
    `INSERT INTO vendedores (id, nombre, source_system) VALUES ('V-R23-INT','R23 Test Vendedor','sap') ON CONFLICT (id) DO NOTHING`
  );
  for (let i = 1; i <= 5; i++) {
    await pool.query(
      `INSERT INTO productos (sku, nombre, precio_lista, source_system)
       VALUES ($1,$2,$3,'sap') ON CONFLICT (sku) DO NOTHING`,
      [`SKU-R23-${i}`, `Producto R23 ${i}`, 1000 * i + 123.45]
    );
  }
}

async function test_firestore_to_pg_flow() {
  const runId = randomUUID();
  // A) 10 clientes con migration_before_images append-only
  for (let i = 1; i <= 10; i++) {
    const id = `CLI-R23-${String(i).padStart(3, '0')}`;
    const cardCode = `C9000${i}`;
    const razon = `R23 Cliente ${i}`;
    await pool.query('BEGIN');
    try {
      const { rows: before } = await pool.query('SELECT * FROM clientes WHERE id=$1', [id]);
      const operation = before.length === 0 ? 'insert' : 'update';
      await pool.query(
        `INSERT INTO clientes (id, card_code, razon_social, vendedor_id, source_system, sync_status, source_updated_at, f8_run_id)
         VALUES ($1,$2,$3,'V-R23-INT','sap','ok',NOW(),$4)
         ON CONFLICT (id) DO UPDATE SET razon_social=EXCLUDED.razon_social, source_updated_at=EXCLUDED.source_updated_at, f8_run_id=EXCLUDED.f8_run_id`,
        [id, cardCode, razon, runId]
      );
      const { rows: after } = await pool.query('SELECT * FROM clientes WHERE id=$1', [id]);
      const postChecksum = sha256json(after[0]);
      await pool.query(
        `INSERT INTO migration_before_images (run_id, table_name, pk_json, before_state, operation, source, pre_write_row_json, post_write_checksum, operation_sequence)
         VALUES ($1, 'clientes', $2, $3, $4, 'f8-r23-test', $5, $6, $7)`,
        [runId, JSON.stringify({ id }), before[0] ?? null, operation, before[0] ?? null, postChecksum, i]
      );
      await pool.query('COMMIT');
    } catch (e) {
      await pool.query('ROLLBACK');
      throw e;
    }
  }
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM clientes WHERE id LIKE 'CLI-R23-%'");
  checkpoint('F8_INSERT_CLIENTES_10', rows[0].n === 10, `inserted=${rows[0].n}`);
  const { rows: mbi } = await pool.query(
    "SELECT count(*)::int AS n FROM migration_before_images WHERE run_id=$1 AND table_name='clientes'",
    [runId]
  );
  checkpoint('F8_MBI_APPEND_ONLY', mbi[0].n === 10, `mbi rows=${mbi[0].n}`);

  // B) 5 pedidos + 10 líneas
  const pedidoIds = [];
  for (let i = 1; i <= 5; i++) {
    const pedidoId = randomUUID();
    pedidoIds.push(pedidoId);
    const clienteId = `CLI-R23-${String(i).padStart(3, '0')}`;
    await pool.query(
      `INSERT INTO pedidos (id, vendedor_id, cliente_id, state, source, source_updated_at, f8_run_id)
       VALUES ($1,'V-R23-INT',$2,'pending','sap',NOW(),$3)`,
      [pedidoId, clienteId, runId]
    );
    for (let j = 1; j <= 2; j++) {
      await pool.query(
        `INSERT INTO pedido_lineas (id, pedido_id, sku, cantidad, precio_unitario, estado, qty_open)
         VALUES ($1,$2,$3,$4,$5,'pending',$4)`,
        [randomUUID(), pedidoId, `SKU-R23-${j}`, 10 * j, 500.75 + j]
      );
    }
  }
  const { rows: ped } = await pool.query("SELECT count(*)::int AS n FROM pedidos WHERE vendedor_id='V-R23-INT'");
  const { rows: linea } = await pool.query("SELECT count(*)::int AS n FROM pedido_lineas WHERE pedido_id IN (SELECT id FROM pedidos WHERE vendedor_id='V-R23-INT')");
  checkpoint('F8_PEDIDOS_5', ped[0].n === 5, `pedidos=${ped[0].n}`);
  checkpoint('F8_PEDIDO_LINEAS_10', linea[0].n === 10, `lineas=${linea[0].n}`);

  // C) Stock asignado
  const saId = randomUUID();
  await pool.query(
    `INSERT INTO stock_asignado (id, pedido_id, pedido_linea_id, sku, qty_asignada, deposito, deposito_codigo, assigned_by)
     SELECT $1, p.id, l.id, l.sku, l.cantidad, '11', '11', 'V-R23-INT'
     FROM pedidos p JOIN pedido_lineas l ON l.pedido_id = p.id
     WHERE p.vendedor_id='V-R23-INT' LIMIT 1`,
    [saId]
  );
  const { rows: sa } = await pool.query("SELECT count(*)::int AS n FROM stock_asignado WHERE id=$1", [saId]);
  checkpoint('F8_STOCK_ASIG', sa[0].n === 1, `rows=${sa[0].n}`);

  // D) Waitlist + items
  const wlId = randomUUID();
  await pool.query(
    `INSERT INTO waitlists (id, vendedor_id, cliente_id)
     VALUES ($1, 'V-R23-INT', 'CLI-R23-001')`,
    [wlId]
  );
  await pool.query(
    `INSERT INTO waitlist_items (id, waitlist_id, sku, cantidad, precio_unitario)
     VALUES ($1,$2,'SKU-R23-3',5,999.99)`,
    [randomUUID(), wlId]
  );
  const { rows: wl } = await pool.query("SELECT count(*)::int AS n FROM waitlist_items WHERE waitlist_id=$1", [wlId]);
  checkpoint('F8_WAITLIST', wl[0].n === 1, `items=${wl[0].n}`);

  // E) Backorder
  const { rows: linea1 } = await pool.query(
    "SELECT l.id, l.pedido_id FROM pedido_lineas l JOIN pedidos p ON p.id=l.pedido_id WHERE p.vendedor_id='V-R23-INT' LIMIT 1"
  );
  await pool.query(
    `INSERT INTO backorder_items (id, pedido_id, pedido_linea_id, sku, qty_pendiente, qty_cumplida)
     VALUES ($1,$2,$3,'SKU-R23-1',3,0)`,
    [randomUUID(), linea1[0].pedido_id, linea1[0].id]
  );
  const { rows: bo } = await pool.query("SELECT count(*)::int AS n FROM backorder_items WHERE pedido_linea_id=$1", [linea1[0].id]);
  checkpoint('F8_BACKORDER', bo[0].n === 1, `items=${bo[0].n}`);

  // F) Targets (month zero-indexed: DIC=11)
  await pool.query(
    `INSERT INTO targets (vendedor_id, year, month, target_ars) VALUES ('V-R23-INT',2026,11,1500000.00)`
  );
  const { rows: tg } = await pool.query("SELECT count(*)::int AS n FROM targets WHERE vendedor_id='V-R23-INT'");
  checkpoint('F8_TARGETS', tg[0].n === 1, `rows=${tg[0].n}`);

  // G) Users
  await pool.query(
    `INSERT INTO users (uid, email, display_name, role, vendor_key) VALUES ('U-R23-001','r23@test.local','R23 Test User','vde','V-R23-INT')`
  );
  const { rows: u } = await pool.query("SELECT count(*)::int AS n FROM users WHERE uid='U-R23-001'");
  checkpoint('F8_USERS', u[0].n === 1, `rows=${u[0].n}`);

  // H) UPDATE sobre cliente existente usando distinto run_id para evitar UQ (run,table,pk).
  //    Este patrón simula un 2do run F8 que modifica un cliente ya migrado.
  const runId2 = randomUUID();
  await pool.query('BEGIN');
  try {
    const { rows: before } = await pool.query("SELECT * FROM clientes WHERE id='CLI-R23-001'");
    await pool.query("UPDATE clientes SET razon_social='R23 Cliente 1 UPDATED' WHERE id='CLI-R23-001'");
    const { rows: after } = await pool.query("SELECT * FROM clientes WHERE id='CLI-R23-001'");
    const postChecksum = sha256json(after[0]);
    await pool.query(
      `INSERT INTO migration_before_images (run_id, table_name, pk_json, before_state, operation, source, pre_write_row_json, post_write_checksum, operation_sequence)
       VALUES ($1, 'clientes', '{"id":"CLI-R23-001"}', $2, 'update', 'f8-r23-test', $3, $4, 1)`,
      [runId2, before[0], before[0], postChecksum]
    );
    await pool.query('COMMIT');
    checkpoint('F8_UPDATE_OP', true, 'update con pre NOT NULL + post NOT NULL OK (run_id2)');
  } catch (e) {
    await pool.query('ROLLBACK');
    checkpoint('F8_UPDATE_OP', false, e.message);
  }

  // H2) Segundo UPSERT dentro del MISMO run → ON CONFLICT DO NOTHING preserva pre A1
  await pool.query('BEGIN');
  try {
    await pool.query(
      `INSERT INTO migration_before_images (run_id, table_name, pk_json, before_state, operation, source, pre_write_row_json, post_write_checksum, operation_sequence)
       VALUES ($1, 'clientes', '{"id":"CLI-R23-001"}', '{"a":"intento_duplicado"}', 'update', 'f8-r23-test', '{"a":"intento_duplicado"}', 'f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1', 2)
       ON CONFLICT (run_id, table_name, (pk_json::text)) DO NOTHING`,
      [runId2]
    );
    const { rows: n } = await pool.query(
      "SELECT count(*)::int AS n FROM migration_before_images WHERE run_id=$1 AND table_name='clientes' AND (pk_json::text)='{\"id\": \"CLI-R23-001\"}'",
      [runId2]
    );
    checkpoint('F8_ONCONFLICT_PRESERVA_PRIMER_PRE', n[0].n === 1, `rows post-duplicado=${n[0].n} (esperado 1)`);
    await pool.query('COMMIT');
  } catch (e) {
    await pool.query('ROLLBACK');
    checkpoint('F8_ONCONFLICT_PRESERVA_PRIMER_PRE', false, e.message);
  }

  // I) DELETE (op=delete: pre NOT NULL, post NULL)
  await pool.query('BEGIN');
  try {
    const { rows: before } = await pool.query("SELECT * FROM clientes WHERE id='CLI-R23-010'");
    if (before[0]) {
      // No podemos borrarlo porque FKs lo bloquean (pedidos). Simulamos con operation=delete sobre entity sin FKs.
      // Borramos un producto sin pedidos
      const { rows: prod } = await pool.query("SELECT * FROM productos WHERE sku='SKU-R23-5'");
      await pool.query("DELETE FROM productos WHERE sku='SKU-R23-5'");
      await pool.query(
        `INSERT INTO migration_before_images (run_id, table_name, pk_json, before_state, operation, source, pre_write_row_json, post_write_checksum, operation_sequence)
         VALUES ($1, 'productos', '{"sku":"SKU-R23-5"}', $2, 'delete', 'f8-r23-test', $3, NULL, 200)`,
        [runId, prod[0], prod[0]]
      );
      await pool.query('COMMIT');
      checkpoint('F8_DELETE_OP', true, 'delete con pre NOT NULL + post NULL OK');
    }
  } catch (e) {
    await pool.query('ROLLBACK');
    checkpoint('F8_DELETE_OP', false, e.message);
  }

  return { runId, pedidoIds };
}

try {
  await cleanupSynthetic();
  await setup();
  const ctx = await test_firestore_to_pg_flow();
  console.log('\n=== Resumen reconciliación ===');
  const summary = await pool.query(`
    SELECT 'clientes' AS entidad, count(*) AS n FROM clientes WHERE id LIKE 'CLI-R23-%'
    UNION ALL SELECT 'pedidos', count(*) FROM pedidos WHERE vendedor_id='V-R23-INT'
    UNION ALL SELECT 'pedido_lineas', count(*) FROM pedido_lineas WHERE pedido_id IN (SELECT id FROM pedidos WHERE vendedor_id='V-R23-INT')
    UNION ALL SELECT 'stock_asignado', count(*) FROM stock_asignado WHERE pedido_id IN (SELECT id FROM pedidos WHERE vendedor_id='V-R23-INT')
    UNION ALL SELECT 'waitlists', count(*) FROM waitlists WHERE vendedor_id='V-R23-INT'
    UNION ALL SELECT 'waitlist_items', count(*) FROM waitlist_items WHERE waitlist_id IN (SELECT id FROM waitlists WHERE vendedor_id='V-R23-INT')
    UNION ALL SELECT 'backorder_items', count(*) FROM backorder_items WHERE pedido_id IN (SELECT id FROM pedidos WHERE vendedor_id='V-R23-INT')
    UNION ALL SELECT 'targets', count(*) FROM targets WHERE vendedor_id='V-R23-INT'
    UNION ALL SELECT 'users', count(*) FROM users WHERE uid LIKE 'U-R23-%'
    UNION ALL SELECT 'productos', count(*) FROM productos WHERE sku LIKE 'SKU-R23-%'
    UNION ALL SELECT 'migration_before_images', count(*) FROM migration_before_images WHERE run_id=$1
  `, [ctx.runId]);
  for (const r of summary.rows) console.log('  ', r);

  console.log('\n=== Entidad x operation en MBI ===');
  const ops = await pool.query(
    "SELECT operation, count(*)::int AS n FROM migration_before_images WHERE run_id=$1 GROUP BY operation ORDER BY operation",
    [ctx.runId]
  );
  for (const r of ops.rows) console.log('  ', r);

  console.log('\n=== Importes (reconciliación comercial sintética) ===');
  const imp = await pool.query(`
    SELECT 'pedido_lineas_sum' AS k, COALESCE(SUM(cantidad * precio_unitario), 0)::numeric AS v
    FROM pedido_lineas WHERE pedido_id IN (SELECT id FROM pedidos WHERE vendedor_id='V-R23-INT')
    UNION ALL
    SELECT 'waitlist_items_sum', COALESCE(SUM(cantidad * precio_unitario), 0)::numeric
    FROM waitlist_items WHERE waitlist_id IN (SELECT id FROM waitlists WHERE vendedor_id='V-R23-INT')
    UNION ALL
    SELECT 'target_ars_sum', COALESCE(SUM(target_ars), 0)::numeric
    FROM targets WHERE vendedor_id='V-R23-INT'
  `);
  for (const r of imp.rows) console.log('  ', r);

  const pass = Object.values(results).every(r => r.pass);
  console.log(`\n=== VEREDICTO: ${pass ? 'PASS' : 'FAIL'} ===`);
  // await cleanupSynthetic();  // no limpiar — queremos verificar persistencia en reports
  process.exit(pass ? 0 : 1);
} catch (e) {
  console.error('ENSAYO ERROR', e);
  process.exit(2);
} finally {
  await pool.end();
}
