/**
 * Real PG writer via pg.Pool. Kysely NO es estrictamente necesario aqui
 * (usamos SQL parametrizado directo porque el dialecto UPSERT es todo
 * ON CONFLICT-pgonly). Esto reduce la superficie de bugs.
 *
 * Features R17 §10:
 *   - UPSERT idempotente con ON CONFLICT DO UPDATE.
 *   - Guard: no sobreescribir si new.source_updated_at < existing (trigger PG).
 *   - Advisory lock por run_id (pg_try_advisory_lock).
 *   - Rollback por run_id (delete WHERE f8_run_id=$1).
 *   - Resume: migration_log + skip collections 'ok'.
 *   - Quarantine flush a migration_quarantine.
 *   - Reconciliacion: count + checksum post-run.
 */

import type { Pool, PoolClient } from 'pg';
import type { LogEntry } from './logger.js';
import type { QuarantineRow } from './quarantine.js';
import type { VendedorPg } from './collections/vendedores.js';
import type { ClientePg } from './collections/clientes.js';
import type { ProductoPg } from './collections/productos.js';
import type { PedidoPg, PedidoLineaPg } from './collections/pedidos.js';
import type { StockSnapshotPg } from './collections/stock-snapshots.js';
import type {
  BuyerStatsPg,
  BuyerWindowPg,
  BuyerTopSkuPg,
  BuyerTopCategoriaPg,
} from './collections/buyer-stats.js';
import type {
  ForecastRunPg,
  ForecastSubfamiliaPg,
  ForecastPointPg,
  ForecastConfigPg,
} from './collections/forecast.js';
import type { TargetPg, TargetAltasPg } from './collections/targets.js';
import type { VisitPg, VisitPhotoPg } from './collections/visits.js';
import type { TaskPg } from './collections/tasks.js';
import type { NotificationPg } from './collections/notifications.js';

// ------------------------------------------------------------
// Advisory lock
// ------------------------------------------------------------

/**
 * Convierte un run_id UUID (string) a un BIGINT estable para
 * pg_advisory_lock. Usa los primeros 15 chars del hex sin guiones
 * para evitar overflow de bigint.
 */
function runIdToLockKey(runId: string): string {
  const hex = runId.replace(/-/g, '').slice(0, 15);
  const n = BigInt('0x' + hex);
  return n.toString();
}

export async function tryAcquireRunLock(pool: Pool, runId: string): Promise<boolean> {
  const key = runIdToLockKey(runId);
  const { rows } = await pool.query<{ acquired: boolean }>(
    'SELECT pg_try_advisory_lock($1::bigint) AS acquired',
    [key],
  );
  return rows[0]?.acquired === true;
}

export async function releaseRunLock(pool: Pool, runId: string): Promise<void> {
  const key = runIdToLockKey(runId);
  await pool.query('SELECT pg_advisory_unlock($1::bigint)', [key]);
}

// ------------------------------------------------------------
// migration_log writer (para el logger.createPgLogger)
// ------------------------------------------------------------

export function makeMigrationLogClient(pool: Pool): {
  insertMigrationLog: (entry: LogEntry) => Promise<void>;
} {
  return {
    async insertMigrationLog(entry: LogEntry): Promise<void> {
      await pool.query(
        `INSERT INTO migration_log
          (run_id, collection, op, severity, message, payload,
           count_fs, count_pg, skipped_count, checksum_fs, checksum_pg,
           started_at, ended_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          entry.runId,
          entry.collection,
          entry.op,
          entry.severity,
          entry.message ?? null,
          entry.payload ? JSON.stringify(entry.payload) : null,
          entry.countFs ?? null,
          entry.countPg ?? null,
          entry.skippedCount ?? null,
          entry.checksumFs ?? null,
          entry.checksumPg ?? null,
          entry.startedAt ?? null,
          entry.endedAt ?? null,
        ],
      );
    },
  };
}

// ------------------------------------------------------------
// Quarantine flush
// ------------------------------------------------------------

export async function flushQuarantine(
  pool: Pool,
  rows: readonly QuarantineRow[],
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Insert en batches de 100 para evitar queries gigantes.
    const CHUNK = 100;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK);
      const vals: unknown[] = [];
      const ph: string[] = [];
      chunk.forEach((_row, idx) => {
        const b = idx * 7;
        ph.push(
          `($${b + 1}::uuid,$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7}::jsonb)`,
        );
      });
      for (const r of chunk) {
        vals.push(
          r.runId,
          r.sourceSystem,
          r.entity,
          r.sourceDocId,
          r.reasonCode,
          r.reasonDetail,
          JSON.stringify(r.rawJson),
        );
      }
      await client.query(
        `INSERT INTO migration_quarantine
          (run_id, source_system, entity, source_doc_id, reason_code, reason_detail, raw_json)
         VALUES ${ph.join(',')}`,
        vals,
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// ------------------------------------------------------------
// Rollback por run_id
// ------------------------------------------------------------

/**
 * Elimina todas las filas insertadas por un run_id dado. El orden
 * respeta las FK (notifications/tasks/visits antes que clientes).
 * Devuelve el conteo por tabla.
 */
export async function rollbackByRunId(
  pool: Pool,
  runId: string,
): Promise<Record<string, number>> {
  // Orden FK-safe (hojas primero).
  const TABLES: readonly string[] = [
    'notifications',
    'tasks',
    'visit_photos', // se borra via cascade de visits
    'visits',
    'target_altas',
    'targets',
    'forecast_point',    // cascade de forecast_subfamilia_output
    'forecast_subfamilia_output', // cascade de forecast_run
    'forecast_run',
    'forecast_config',
    'client_buyer_stats_top_sku',    // cascade
    'client_buyer_stats_top_categoria',
    'client_buyer_stats_window',
    'client_buyer_stats',
    'stock_snapshots',
    'pedido_lineas',
    'pedidos',
    'productos',
    'clientes',
    'vendedores',
  ];

  const result: Record<string, number> = {};
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const tbl of TABLES) {
      // Chequeamos si la tabla tiene la columna f8_run_id (algunas son hijas sin la columna, se borran via cascade).
      const { rows: cols } = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = $1 AND column_name = 'f8_run_id'`,
        [tbl],
      );
      if (cols.length === 0) continue;
      const res = await client.query(
        `DELETE FROM ${tbl} WHERE f8_run_id = $1::uuid`,
        [runId],
      );
      result[tbl] = res.rowCount ?? 0;
    }
    await client.query(
      `INSERT INTO migration_log (run_id, collection, op, severity, message)
       VALUES ($1::uuid, '_run', 'rollback', 'INFO', $2)`,
      [runId, `rollback OK: ${JSON.stringify(result)}`],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return result;
}

// ------------------------------------------------------------
// Resume: lee collections ya 'ok' para un run_id
// ------------------------------------------------------------

export async function listCompletedCollections(
  pool: Pool,
  runId: string,
): Promise<Set<string>> {
  const { rows } = await pool.query<{ collection: string }>(
    `SELECT DISTINCT collection
       FROM migration_log
      WHERE run_id = $1::uuid
        AND op = 'migrate'
        AND severity IN ('INFO','WARN')
        AND collection NOT IN ('_run')`,
    [runId],
  );
  return new Set(rows.map((r) => r.collection));
}

// ------------------------------------------------------------
// Reconciliacion
// ------------------------------------------------------------

export async function reconcileCounts(
  pool: Pool,
  runId: string,
): Promise<Record<string, number>> {
  const TABLES: readonly string[] = [
    'vendedores',
    'clientes',
    'productos',
    'pedidos',
    'pedido_lineas',
    'stock_snapshots',
    'client_buyer_stats',
    'client_buyer_stats_window',
    'forecast_run',
    'forecast_subfamilia_output',
    'forecast_point',
    'forecast_config',
    'targets',
    'target_altas',
    'visits',
    'visit_photos',
    'tasks',
    'notifications',
  ];
  const out: Record<string, number> = {};
  for (const tbl of TABLES) {
    const { rows: cols } = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name=$1 AND column_name='f8_run_id'`,
      [tbl],
    );
    const hasRun = cols.length > 0;
    const sql = hasRun
      ? `SELECT COUNT(*)::int AS c FROM ${tbl} WHERE f8_run_id = $1::uuid`
      : `SELECT COUNT(*)::int AS c FROM ${tbl}`;
    const params = hasRun ? [runId] : [];
    const { rows } = await pool.query<{ c: number }>(sql, params);
    out[tbl] = rows[0]?.c ?? 0;
  }
  return out;
}

// ------------------------------------------------------------
// Writers
// ------------------------------------------------------------

function buildMultiRowInsert(
  table: string,
  columns: readonly string[],
  rows: readonly Record<string, unknown>[],
  conflict: {
    conflictCols: readonly string[];
    updateCols: readonly string[];
    whereNewer: boolean;
    /**
     * Si la unique restriction es parcial (p.ej. WHERE col IS NOT NULL),
     * PostgreSQL exige el predicate al final de ON CONFLICT (col).
     */
    conflictPredicate?: string;
  },
): { sql: string; values: unknown[] } {
  const values: unknown[] = [];
  const placeholders: string[] = [];
  rows.forEach((r, idx) => {
    const ph: string[] = [];
    columns.forEach((col, ci) => {
      values.push(r[col]);
      ph.push(`$${idx * columns.length + ci + 1}`);
    });
    placeholders.push(`(${ph.join(',')})`);
  });
  const setClause = conflict.updateCols
    .map((c) => `${c} = EXCLUDED.${c}`)
    .join(', ');
  const whereClause = conflict.whereNewer
    ? ` WHERE ${table}.source_updated_at IS NULL OR EXCLUDED.source_updated_at IS NULL OR EXCLUDED.source_updated_at >= ${table}.source_updated_at`
    : '';
  const predicate = conflict.conflictPredicate ? ` WHERE ${conflict.conflictPredicate}` : '';
  const sql = `INSERT INTO ${table} (${columns.join(',')})
    VALUES ${placeholders.join(',')}
    ON CONFLICT (${conflict.conflictCols.join(',')})${predicate} DO UPDATE SET ${setClause}${whereClause}`;
  return { sql, values };
}

async function runWriteTxn<T>(
  client: PoolClient,
  fn: () => Promise<T>,
): Promise<T> {
  await client.query('BEGIN');
  try {
    const r = await fn();
    await client.query('COMMIT');
    return r;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

// --- Vendedores ---
export async function upsertVendedores(
  pool: Pool,
  rows: readonly VendedorPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId, source_updated_at: null }));
      const q = buildMultiRowInsert(
        'vendedores',
        ['id', 'nombre', 'email', 'zona', 'activo', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['id'],
          updateCols: ['nombre', 'email', 'zona', 'activo', 'f8_run_id'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Clientes ---
export async function upsertClientes(
  pool: Pool,
  rows: readonly ClientePg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId, source_updated_at: null }));
      const q = buildMultiRowInsert(
        'clientes',
        ['id', 'card_code', 'razon_social', 'cuit', 'provincia', 'localidad', 'vendedor_id', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['id'],
          updateCols: ['card_code', 'razon_social', 'cuit', 'provincia', 'localidad', 'vendedor_id', 'f8_run_id'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Productos ---
export async function upsertProductos(
  pool: Pool,
  rows: readonly ProductoPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      const q = buildMultiRowInsert(
        'productos',
        ['sku', 'nombre', 'marca', 'familia', 'subfamilia', 'precio_lista', 'moneda', 'activo', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['sku'],
          updateCols: ['nombre', 'marca', 'familia', 'subfamilia', 'precio_lista', 'moneda', 'activo', 'f8_run_id'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Pedidos ---
export async function upsertPedidosHeader(
  pool: Pool,
  rows: readonly PedidoPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      const q = buildMultiRowInsert(
        'pedidos',
        ['id', 'legacy_firestore_id', 'vendedor_id', 'cliente_id', 'state', 'doc_num', 'notas', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['legacy_firestore_id'],
          conflictPredicate: 'legacy_firestore_id IS NOT NULL',
          updateCols: ['vendedor_id', 'cliente_id', 'state', 'doc_num', 'notas', 'f8_run_id'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertPedidosLineas(
  pool: Pool,
  rows: readonly PedidoLineaPg[],
  _runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      // pedido_lineas no tiene PK natural distinta de (id); ON CONFLICT (id).
      // R14 agrego qty_open NOT NULL con backfill = cantidad. Inicializamos.
      const augmented = rows.map((r) => ({ ...r, qty_open: r.cantidad }));
      const q = buildMultiRowInsert(
        'pedido_lineas',
        ['id', 'pedido_id', 'sku', 'cantidad', 'precio_unitario', 'qty_open'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['id'],
          updateCols: ['pedido_id', 'sku', 'cantidad', 'precio_unitario', 'qty_open'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Stock snapshots ---
export async function upsertStock(
  pool: Pool,
  rows: readonly StockSnapshotPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      // stock_snapshots PK: (sku, deposito, as_of). Pero el schema R10
      // usa un PK sintetico. Verificamos columnas.
      const { rows: pkCols } = await client.query<{ attname: string }>(
        `SELECT a.attname FROM pg_index i
          JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
         WHERE i.indrelid = 'stock_snapshots'::regclass AND i.indisprimary`,
      );
      const pkNames = pkCols.map((r) => r.attname);
      const conflictCols = pkNames.length > 0 ? pkNames : ['sku', 'deposito', 'as_of'];

      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      const q = buildMultiRowInsert(
        'stock_snapshots',
        ['sku', 'deposito', 'libre', 'reservado', 'libre_transito', 'as_of', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols,
          updateCols: ['libre', 'reservado', 'libre_transito', 'as_of', 'f8_run_id'],
          whereNewer: false,
        },
      );
      try {
        await client.query(q.sql, q.values);
      } catch (err) {
        // Si PK sintetico (id) sin natural, fallback: INSERT sin conflict (acepta dups).
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('no unique') || msg.includes('does not match')) {
          const plain = `INSERT INTO stock_snapshots (sku, deposito, libre, reservado, libre_transito, as_of, f8_run_id)
             VALUES ${augmented
               .map(
                 (_, i) =>
                   `($${i * 7 + 1}, $${i * 7 + 2}, $${i * 7 + 3}, $${i * 7 + 4}, $${i * 7 + 5}, $${i * 7 + 6}::timestamptz, $${i * 7 + 7}::uuid)`,
               )
               .join(',')}`;
          const plainVals: unknown[] = [];
          for (const r of augmented) {
            plainVals.push(r.sku, r.deposito, r.libre, r.reservado, r.libre_transito, r.as_of, r.f8_run_id);
          }
          await client.query(plain, plainVals);
        } else {
          throw err;
        }
      }
    });
  } finally {
    client.release();
  }
}

// --- Buyer stats (4 tablas) ---
export async function upsertBuyerStatsHeader(
  pool: Pool,
  rows: readonly BuyerStatsPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      const q = buildMultiRowInsert(
        'client_buyer_stats',
        ['card_code', 'card_name', 'provincia', 'localidad', 'direccion', 'last_run_at',
          'legacy_firestore_id', 'source_updated_at', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['card_code'],
          updateCols: ['card_name', 'provincia', 'localidad', 'direccion', 'last_run_at',
            'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertBuyerWindows(
  pool: Pool,
  rows: readonly BuyerWindowPg[],
  _runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const q = buildMultiRowInsert(
        'client_buyer_stats_window',
        ['card_code', 'window_months', 'monto_total', 'monto_bruto', 'notas_credito_ars',
          'notas_credito_count', 'facturas_count', 'monto_promedio', 'primera_compra',
          'ultima_compra', 'frecuencia_dias', 'facturas_por_mes', 'dias_desde_ultima'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['card_code', 'window_months'],
          updateCols: ['monto_total', 'monto_bruto', 'notas_credito_ars', 'notas_credito_count',
            'facturas_count', 'monto_promedio', 'primera_compra', 'ultima_compra',
            'frecuencia_dias', 'facturas_por_mes', 'dias_desde_ultima'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertBuyerTopSku(
  pool: Pool,
  rows: readonly BuyerTopSkuPg[],
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const q = buildMultiRowInsert(
        'client_buyer_stats_top_sku',
        ['card_code', 'window_months', 'rank_pos', 'sku', 'nombre', 'qty', 'monto', 'pct_monto', 'categoria'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['card_code', 'window_months', 'rank_pos'],
          updateCols: ['sku', 'nombre', 'qty', 'monto', 'pct_monto', 'categoria'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertBuyerTopCategoria(
  pool: Pool,
  rows: readonly BuyerTopCategoriaPg[],
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const q = buildMultiRowInsert(
        'client_buyer_stats_top_categoria',
        ['card_code', 'window_months', 'rank_pos', 'categoria', 'monto', 'pct_monto'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['card_code', 'window_months', 'rank_pos'],
          updateCols: ['categoria', 'monto', 'pct_monto'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Forecast (4 tablas) ---
export async function upsertForecastRuns(
  pool: Pool,
  rows: readonly ForecastRunPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      // Para evitar violar uq_forecast_run_current (parcial sobre is_current),
      // primero bajamos is_current=false si llega uno nuevo con is_current=true.
      const anyCurrent = rows.some((r) => r.is_current);
      if (anyCurrent) {
        await client.query(
          "UPDATE forecast_run SET is_current = FALSE WHERE is_current = TRUE AND version_id <> ANY($1::text[])",
          [rows.filter((r) => r.is_current).map((r) => r.version_id)],
        );
      }
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      const q = buildMultiRowInsert(
        'forecast_run',
        ['version_id', 'approach', 'generated_at', 'is_current', 'wape_median',
          'n_subfamilias', 'n_wape_lt_03', 'n_wape_lt_05',
          'legacy_firestore_id', 'source_updated_at', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['version_id'],
          updateCols: ['approach', 'generated_at', 'is_current', 'wape_median',
            'n_subfamilias', 'n_wape_lt_03', 'n_wape_lt_05',
            'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertForecastSubfamilias(
  pool: Pool,
  rows: readonly ForecastSubfamiliaPg[],
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const q = buildMultiRowInsert(
        'forecast_subfamilia_output',
        ['version_id', 'subfamilia_slug', 'subfamilia', 'wape', 'bias', 'mae',
          'n_obs', 'horizon', 'backtest_h', 'backtest_windows', 'approach'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['version_id', 'subfamilia_slug'],
          updateCols: ['subfamilia', 'wape', 'bias', 'mae', 'n_obs', 'horizon',
            'backtest_h', 'backtest_windows', 'approach'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertForecastPoints(
  pool: Pool,
  rows: readonly ForecastPointPg[],
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const q = buildMultiRowInsert(
        'forecast_point',
        ['version_id', 'subfamilia_slug', 'ds', 'h', 'y_hat', 'pi_lo', 'pi_hi', 'model', 'alpha'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['version_id', 'subfamilia_slug', 'ds'],
          updateCols: ['h', 'y_hat', 'pi_lo', 'pi_hi', 'model', 'alpha'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertForecastConfig(
  pool: Pool,
  rows: readonly ForecastConfigPg[],
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const q = buildMultiRowInsert(
        'forecast_config',
        ['bucket', 'key', 'value_numeric', 'value_boolean', 'value_text', 'updated_by'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['bucket', 'key'],
          updateCols: ['value_numeric', 'value_boolean', 'value_text', 'updated_by'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Targets ---
export async function upsertTargets(
  pool: Pool,
  rows: readonly TargetPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      const q = buildMultiRowInsert(
        'targets',
        ['vendedor_id', 'year', 'month', 'target_ars', 'target_reel', 'target_canas',
          'target_lineas', 'target_visitas', 'updated_by', 'updated_by_email',
          'legacy_doc_id', 'source_updated_at', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['vendedor_id', 'year', 'month'],
          updateCols: ['target_ars', 'target_reel', 'target_canas', 'target_lineas',
            'target_visitas', 'updated_by', 'updated_by_email', 'legacy_doc_id',
            'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertTargetAltas(
  pool: Pool,
  rows: readonly TargetAltasPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      const q = buildMultiRowInsert(
        'target_altas',
        ['vendedor_id', 'year', 'month', 'alta_ids', 'updated_by',
          'legacy_firestore_id', 'source_updated_at', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['vendedor_id', 'year', 'month'],
          updateCols: ['alta_ids', 'updated_by', 'legacy_firestore_id',
            'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Visits + photos ---
export async function upsertVisits(
  pool: Pool,
  rows: readonly VisitPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      const q = buildMultiRowInsert(
        'visits',
        ['id', 'legacy_firestore_id', 'cliente_id', 'vendedor_id', 'interaction_type',
          'forma_contacto', 'owner_uid', 'created_by_uid', 'on_behalf_of', 'fecha',
          'tienda', 'provincia', 'localidad', 'comentario',
          'gps_status', 'gps_lat', 'gps_lon', 'gps_accuracy_m', 'gps_captured_at',
          'gps_distance_m', 'gps_ref_lat', 'gps_ref_lon', 'gps_ref_source', 'gps_error',
          'source_updated_at', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['legacy_firestore_id'],
          conflictPredicate: 'legacy_firestore_id IS NOT NULL',
          updateCols: ['cliente_id', 'vendedor_id', 'interaction_type', 'forma_contacto',
            'owner_uid', 'created_by_uid', 'on_behalf_of', 'fecha', 'tienda', 'provincia',
            'localidad', 'comentario', 'gps_status', 'gps_lat', 'gps_lon', 'gps_accuracy_m',
            'gps_captured_at', 'gps_distance_m', 'gps_ref_lat', 'gps_ref_lon',
            'gps_ref_source', 'gps_error', 'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertVisitPhotos(
  pool: Pool,
  rows: readonly VisitPhotoPg[],
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      // visit_photos tiene trigger cap=20 por visit_id (BEFORE INSERT). Insert directo.
      const q = buildMultiRowInsert(
        'visit_photos',
        ['id', 'visit_id', 'storage_path', 'bucket', 'mime_type', 'size_bytes', 'captured_at', 'sha256'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['id'],
          updateCols: ['storage_path', 'bucket', 'mime_type', 'size_bytes', 'captured_at', 'sha256'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Tasks ---
export async function upsertTasks(
  pool: Pool,
  rows: readonly TaskPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      const q = buildMultiRowInsert(
        'tasks',
        ['id', 'legacy_firestore_id', 'vendedor_id', 'cliente_id', 'visit_id',
          'title', 'notes', 'state', 'priority', 'due_date', 'completed_at',
          'created_by_uid', 'source_updated_at', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['legacy_firestore_id'],
          conflictPredicate: 'legacy_firestore_id IS NOT NULL',
          updateCols: ['vendedor_id', 'cliente_id', 'visit_id', 'title', 'notes',
            'state', 'priority', 'due_date', 'completed_at', 'created_by_uid',
            'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Notifications ---
export async function upsertNotifications(
  pool: Pool,
  rows: readonly NotificationPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      // Columna payload es JSONB; serializar a string si es objeto.
      const normalized = augmented.map((r) => ({
        ...r,
        payload: r.payload !== null ? JSON.stringify(r.payload) : null,
      }));
      const q = buildMultiRowInsert(
        'notifications',
        ['id', 'legacy_firestore_id', 'idempotency_key', 'type', 'channel',
          'target_uid', 'target_email', 'from_uid', 'from_email',
          'title', 'body', 'payload', 'state', 'sent_at', 'read_at', 'attempts',
          'source_updated_at', 'f8_run_id'],
        normalized as unknown as Record<string, unknown>[],
        {
          conflictCols: ['target_uid', 'idempotency_key'],
          updateCols: ['type', 'channel', 'target_email', 'from_uid', 'from_email',
            'title', 'body', 'payload', 'state', 'sent_at', 'read_at', 'attempts',
            'legacy_firestore_id', 'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}
