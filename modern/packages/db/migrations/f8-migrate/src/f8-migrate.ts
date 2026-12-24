/**
 * F8 migrate CLI entry point (R17 §10 real implementation).
 *
 * Modos:
 *   pnpm f8-migrate                                   -> dry-run contra fixtures.
 *   pnpm f8-migrate --commit --pg-url=postgres://...  -> commit contra PG local.
 *   pnpm f8-migrate --rollback-run=<uuid> --commit    -> borra run.
 *   pnpm f8-migrate --resume-run=<uuid> --commit      -> reanuda.
 *
 * No alcanza prod sin --yes-i-am-sure --authorized-by=<ticket>.
 * NO MIGRAR DATOS PRODUCTIVOS en este frente (R17 §10).
 */

import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { parseArgs, type Config } from './config.js';
import { createStdoutLogger, createPgLogger, type Logger } from './logger.js';
import { createFirestoreReader, type FirestoreReader } from './firestore-reader.js';
import { loadFixture, type FixtureName } from './fixtures-loader.js';
import { QuarantineBucket } from './quarantine.js';
import { migrateProductos } from './collections/productos.js';
import { migrateClientes, transformClientes } from './collections/clientes.js';
import { migrateVendedores, transformVendedores } from './collections/vendedores.js';
import { migratePedidos, type Lookups } from './collections/pedidos.js';
import { migrateStock } from './collections/stock-snapshots.js';
import { migrateBuyerStats, type BuyerLookups } from './collections/buyer-stats.js';
import { migrateForecast } from './collections/forecast.js';
import { migrateTargets } from './collections/targets.js';
import { transformVisits, type VisitsLookups } from './collections/visits.js';
import { migrateTasks, type TasksLookups } from './collections/tasks.js';
import { migrateNotifications } from './collections/notifications.js';
import {
  tryAcquireRunLock,
  releaseRunLock,
  makeMigrationLogClient,
  flushQuarantine,
  rollbackByRunId,
  listCompletedCollections,
  reconcileCounts,
  upsertVendedores,
  upsertClientes,
  upsertProductos,
  upsertPedidosHeader,
  upsertPedidosLineas,
  upsertStock,
  upsertBuyerStatsHeader,
  upsertBuyerWindows,
  upsertBuyerTopSku,
  upsertBuyerTopCategoria,
  upsertForecastRuns,
  upsertForecastSubfamilias,
  upsertForecastPoints,
  upsertForecastConfig,
  upsertTargets,
  upsertTargetAltas,
  upsertVisits,
  upsertVisitPhotos,
  upsertTasks,
  upsertNotifications,
} from './pg-writer.js';

const COLLECTIONS: readonly string[] = [
  'vendedores',
  'clientes',
  'productos',
  'pedidos',
  'stock_snapshots',
  'client_buyer_stats',
  'forecast',
  'targets',
  'visits',
  'tasks',
  'notifications',
];

export interface RunResult {
  runId: string;
  exitCode: number;
  counts: Record<string, number>;
  quarantineCount: number;
  checksums: Record<string, { in: string; out: string }>;
}

async function main(argv: readonly string[]): Promise<number> {
  const config = parseArgs(argv);
  const runId = config.resumeRunId ?? randomUUID();

  // Pool only if PG-involved.
  const needsPg = config.mode === 'commit' || config.rollbackRunId !== null;
  const pool = needsPg
    ? new Pool(
        config.pgUrl
          ? { connectionString: config.pgUrl }
          : {
              host: process.env.POSTGRES_HOST ?? 'localhost',
              port: Number(process.env.POSTGRES_PORT ?? 5432),
              database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
              user: process.env.POSTGRES_USER ?? 'postgres',
              password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
            },
      )
    : null;

  const logger: Logger = pool
    ? createPgLogger(makeMigrationLogClient(pool))
    : createStdoutLogger();

  try {
    // Rollback early exit.
    if (config.rollbackRunId && pool) {
      await logger.log({
        runId: config.rollbackRunId,
        collection: '_run',
        op: 'rollback',
        severity: 'INFO',
        message: `Rollback start`,
        startedAt: new Date(),
        endedAt: new Date(),
      });
      const result = await rollbackByRunId(pool, config.rollbackRunId);
      await logger.log({
        runId: config.rollbackRunId,
        collection: '_run',
        op: 'rollback',
        severity: 'INFO',
        message: `Rollback OK: ${JSON.stringify(result)}`,
        startedAt: new Date(),
        endedAt: new Date(),
      });
      return 0;
    }

    // Advisory lock (solo en commit real).
    if (pool && config.mode === 'commit') {
      const got = await tryAcquireRunLock(pool, runId);
      if (!got) {
        await logger.log({
          runId,
          collection: '_run',
          op: 'migrate',
          severity: 'ERROR',
          message: `No se pudo adquirir advisory lock para run_id=${runId} (otra corrida en progreso).`,
          startedAt: new Date(),
          endedAt: new Date(),
        });
        return 3;
      }
    }

    await logger.log({
      runId,
      collection: '_run',
      op: 'migrate',
      severity: 'INFO',
      message: `F8 start source=${config.source} mode=${config.mode} resume=${config.resumeRunId ?? '-'}`,
      startedAt: new Date(),
      endedAt: new Date(),
    });

    const completed = pool && config.resumeRunId
      ? await listCompletedCollections(pool, config.resumeRunId)
      : new Set<string>();

    const result = await runOrchestrator({
      config,
      runId,
      pool,
      logger,
      completed,
    });

    // Reconciliacion al final.
    if (pool) {
      const counts = await reconcileCounts(pool, runId);
      await logger.log({
        runId,
        collection: '_run',
        op: 'post_check',
        severity: 'INFO',
        message: `Reconciliacion ${JSON.stringify(counts)}`,
        startedAt: new Date(),
        endedAt: new Date(),
      });
      result.counts = counts;
    }

    await logger.log({
      runId,
      collection: '_run',
      op: 'post_check',
      severity: 'INFO',
      message: `F8 end exitCode=${result.exitCode} quarantine=${result.quarantineCount}`,
      startedAt: new Date(),
      endedAt: new Date(),
    });

    return result.exitCode;
  } finally {
    if (pool && config.mode === 'commit' && !config.rollbackRunId) {
      try {
        await releaseRunLock(pool, runId);
      } catch {
        /* ignore */
      }
    }
    if (pool) await pool.end();
  }
}

export interface OrchestratorOpts {
  config: Config;
  runId: string;
  pool: Pool | null;
  logger: Logger;
  completed: Set<string>;
  // Injectable reader (tests).
  reader?: FirestoreReader;
}

export async function runOrchestrator(opts: OrchestratorOpts): Promise<RunResult> {
  const { config, runId, pool, logger, completed } = opts;
  const commit = config.mode === 'commit' && pool !== null;

  const toRun = (config.only ?? [...COLLECTIONS]).filter((c) => COLLECTIONS.includes(c));
  const quarantine = new QuarantineBucket();
  const sourceSystem = config.source === 'firestore'
    ? 'firestore'
    : config.source === 'emulator'
      ? 'emulator'
      : 'fixtures';

  const checksums: Record<string, { in: string; out: string }> = {};
  let exitCode = 0;

  // Lookups cross-entity.
  const vendedoresById = new Set<string>();
  const clientesByCardCode = new Map<string, string>();
  const clientesById = new Set<string>();
  const visitLegacyToUuid = new Map<string, string>();

  for (const col of toRun) {
    if (completed.has(col)) {
      await logger.log({
        runId,
        collection: col,
        op: 'migrate',
        severity: 'INFO',
        message: 'skip: completada en run previo',
        startedAt: new Date(),
        endedAt: new Date(),
      });
      continue;
    }
    const started = new Date();
    try {
      await runSingleCollection(col, {
        opts,
        runId,
        pool,
        commit,
        sourceSystem,
        quarantine,
        checksums,
        vendedoresById,
        clientesByCardCode,
        clientesById,
        visitLegacyToUuid,
        logger,
        started,
      });
    } catch (err) {
      await logger.log({
        runId,
        collection: col,
        op: 'migrate',
        severity: 'ERROR',
        message: err instanceof Error ? err.message : String(err),
        startedAt: started,
        endedAt: new Date(),
      });
      exitCode = 2;
      break;
    }
  }

  // Flush quarantine siempre, incluso en dry-run (si hay pool).
  if (pool && quarantine.all.length > 0) {
    await flushQuarantine(pool, quarantine.all);
  }

  return {
    runId,
    exitCode,
    counts: {},
    quarantineCount: quarantine.all.length,
    checksums,
  };
}

interface SingleCollCtx {
  opts: OrchestratorOpts;
  runId: string;
  pool: Pool | null;
  commit: boolean;
  sourceSystem: 'firestore' | 'fixtures' | 'emulator';
  quarantine: QuarantineBucket;
  checksums: Record<string, { in: string; out: string }>;
  vendedoresById: Set<string>;
  clientesByCardCode: Map<string, string>;
  clientesById: Set<string>;
  visitLegacyToUuid: Map<string, string>;
  logger: Logger;
  started: Date;
}

async function runSingleCollection(col: string, ctx: SingleCollCtx): Promise<void> {
  const { config } = ctx.opts;
  const records = await loadRecords(config, col, ctx.opts.reader);

  switch (col) {
    case 'vendedores': {
      const pre = transformVendedores(records);
      for (const r of pre.rows) ctx.vendedoresById.add(r.id);
      const res = await migrateVendedores(records, {
        upsertMany: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertVendedores(ctx.pool, rows, ctx.runId);
        },
      }, { commit: ctx.commit });
      ctx.checksums[col] = { in: res.checksumIn, out: res.checksumOut };
      await logResult(ctx.logger, ctx.runId, col, ctx.started, res.countIn, res.countOut, res.skippedCount, res.checksumIn, res.checksumOut);
      break;
    }
    case 'clientes': {
      const pre = transformClientes(records);
      for (const r of pre.rows) {
        if (r.card_code) ctx.clientesByCardCode.set(r.card_code, r.id);
        ctx.clientesById.add(r.id);
      }
      const res = await migrateClientes(records, {
        upsertMany: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertClientes(ctx.pool, rows, ctx.runId);
        },
      }, { commit: ctx.commit });
      ctx.checksums[col] = { in: res.checksumIn, out: res.checksumOut };
      await logResult(ctx.logger, ctx.runId, col, ctx.started, res.countIn, res.countOut, res.skippedCount, res.checksumIn, res.checksumOut);
      break;
    }
    case 'productos': {
      const res = await migrateProductos(records, {
        upsertMany: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertProductos(ctx.pool, rows, ctx.runId);
        },
      }, { commit: ctx.commit });
      ctx.checksums[col] = { in: res.checksumIn, out: res.checksumOut };
      await logResult(ctx.logger, ctx.runId, col, ctx.started, res.countIn, res.countOut, res.skippedCount, res.checksumIn, res.checksumOut);
      break;
    }
    case 'pedidos': {
      const lookups: Lookups = {
        vendedoresById: ctx.vendedoresById,
        clientesByCardCode: ctx.clientesByCardCode,
      };
      const res = await migratePedidos(records, lookups, {
        upsertHeader: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertPedidosHeader(ctx.pool, rows, ctx.runId);
        },
        upsertLineas: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertPedidosLineas(ctx.pool, rows, ctx.runId);
        },
      }, {
        commit: ctx.commit,
        genUuid: () => randomUUID(),
      });
      // Pedidos usa su propio warning[] como quarantine shim. Volcamos.
      for (const w of res.warnings) {
        ctx.quarantine.push({
          runId: ctx.runId,
          sourceSystem: ctx.sourceSystem,
          entity: 'pedidos',
          sourceDocId: w.id ?? null,
          reasonCode: w.reason.includes('vendorKey') ? 'fk_vendedor_missing'
            : w.reason.includes('cardCode') ? 'fk_cliente_missing'
              : 'zod_invalid',
          reasonDetail: w.reason,
          rawJson: { id: w.id, reason: w.reason },
        });
      }
      ctx.checksums[col] = { in: res.checksumIn, out: res.checksumOutHeader };
      await logResult(ctx.logger, ctx.runId, col, ctx.started, res.countIn, res.countOutHeader, res.skippedCount, res.checksumIn, res.checksumOutHeader);
      break;
    }
    case 'stock_snapshots': {
      const res = await migrateStock(records, {
        upsertMany: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertStock(ctx.pool, rows, ctx.runId);
        },
      }, { commit: ctx.commit });
      ctx.checksums[col] = { in: res.checksumIn, out: res.checksumOut };
      await logResult(ctx.logger, ctx.runId, col, ctx.started, res.countIn, res.countOut, res.skippedCount, res.checksumIn, res.checksumOut);
      break;
    }
    case 'client_buyer_stats': {
      const lookups: BuyerLookups = { clientesByCardCode: new Set(ctx.clientesByCardCode.keys()) };
      const res = await migrateBuyerStats(records, lookups, {
        upsertHeader: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertBuyerStatsHeader(ctx.pool, rows, ctx.runId);
        },
        upsertWindows: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertBuyerWindows(ctx.pool, rows, ctx.runId);
        },
        upsertTopSku: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertBuyerTopSku(ctx.pool, rows);
        },
        upsertTopCategoria: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertBuyerTopCategoria(ctx.pool, rows);
        },
      }, ctx.quarantine, { commit: ctx.commit, runId: ctx.runId, sourceSystem: ctx.sourceSystem });
      ctx.checksums[col] = { in: res.checksumIn, out: res.checksumOutHeader };
      await logResult(ctx.logger, ctx.runId, col, ctx.started, res.countIn, res.countOutHeader, res.skippedCount, res.checksumIn, res.checksumOutHeader);
      break;
    }
    case 'forecast': {
      // forecast tiene 2 sub-fixtures.
      const runs = records; // config.only='forecast' usa forecast_runs
      const cfgRecs = await loadRecords(config, 'forecast_config', ctx.opts.reader);
      const res = await migrateForecast(runs, cfgRecs, {
        upsertRuns: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertForecastRuns(ctx.pool, rows, ctx.runId);
        },
        upsertSubfamilias: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertForecastSubfamilias(ctx.pool, rows);
        },
        upsertPoints: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertForecastPoints(ctx.pool, rows);
        },
        upsertConfig: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertForecastConfig(ctx.pool, rows);
        },
      }, ctx.quarantine, { commit: ctx.commit, runId: ctx.runId, sourceSystem: ctx.sourceSystem });
      ctx.checksums[col] = { in: res.checksumRunsIn, out: res.checksumRunsOut };
      await logResult(ctx.logger, ctx.runId, col, ctx.started, res.countInRuns, res.countOutRuns, res.skippedRunsCount, res.checksumRunsIn, res.checksumRunsOut);
      break;
    }
    case 'targets': {
      const altasRecs = await loadRecords(config, 'target_altas', ctx.opts.reader);
      const res = await migrateTargets(records, altasRecs, {
        vendedoresById: ctx.vendedoresById,
      }, {
        upsertTargets: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertTargets(ctx.pool, rows, ctx.runId);
        },
        upsertTargetAltas: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertTargetAltas(ctx.pool, rows, ctx.runId);
        },
      }, ctx.quarantine, { commit: ctx.commit, runId: ctx.runId, sourceSystem: ctx.sourceSystem });
      ctx.checksums[col] = { in: res.checksumTargetsIn, out: res.checksumTargetsOut };
      await logResult(ctx.logger, ctx.runId, col, ctx.started, res.countInTargets, res.countOutTargets, res.skippedTargets, res.checksumTargetsIn, res.checksumTargetsOut);
      break;
    }
    case 'visits': {
      const lookups: VisitsLookups = {
        clientesById: ctx.clientesById,
        vendedoresById: ctx.vendedoresById,
      };
      // Transform once + capture visit_id mapping for tasks FK.
      const pre = transformVisits(records, lookups, ctx.quarantine,
        ctx.runId, ctx.sourceSystem, () => randomUUID());
      for (const v of pre.visits) ctx.visitLegacyToUuid.set(v.legacy_firestore_id, v.id);

      // Checksums y writes (sin re-transformar).
      const checksumIn = (await import('./checksum.js')).checksumRecords(
        pre.rawValidated as unknown as Array<Record<string, unknown>>,
        ['id', 'clienteId', 'vendorKey', 'fecha'],
      );
      const checksumOut = (await import('./checksum.js')).checksumRecords(
        pre.visits as unknown as Array<Record<string, unknown>>,
        ['legacy_firestore_id', 'cliente_id', 'vendedor_id', 'fecha'],
      );

      if (ctx.pool && ctx.commit) {
        await upsertVisits(ctx.pool, pre.visits, ctx.runId);
        await upsertVisitPhotos(ctx.pool, pre.photos);
      }

      ctx.checksums[col] = { in: checksumIn, out: checksumOut };
      const skippedHere = ctx.quarantine.countByEntity('visits');
      await logResult(ctx.logger, ctx.runId, col, ctx.started,
        records.length, pre.visits.length, skippedHere, checksumIn, checksumOut);
      break;
    }
    case 'tasks': {
      const lookups: TasksLookups = {
        clientesById: ctx.clientesById,
        vendedoresById: ctx.vendedoresById,
        visitLegacyToUuid: ctx.visitLegacyToUuid,
      };
      const res = await migrateTasks(records, lookups, {
        upsertMany: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertTasks(ctx.pool, rows, ctx.runId);
        },
      }, ctx.quarantine, {
        commit: ctx.commit,
        runId: ctx.runId,
        sourceSystem: ctx.sourceSystem,
        genUuid: () => randomUUID(),
      });
      ctx.checksums[col] = { in: res.checksumIn, out: res.checksumOut };
      await logResult(ctx.logger, ctx.runId, col, ctx.started, res.countIn, res.countOut, res.skippedCount, res.checksumIn, res.checksumOut);
      break;
    }
    case 'notifications': {
      const res = await migrateNotifications(records, {
        upsertMany: async (rows) => {
          if (ctx.pool && ctx.commit) await upsertNotifications(ctx.pool, rows, ctx.runId);
        },
      }, ctx.quarantine, {
        commit: ctx.commit,
        runId: ctx.runId,
        sourceSystem: ctx.sourceSystem,
        genUuid: () => randomUUID(),
      });
      ctx.checksums[col] = { in: res.checksumIn, out: res.checksumOut };
      await logResult(ctx.logger, ctx.runId, col, ctx.started, res.countIn, res.countOut, res.skippedCount, res.checksumIn, res.checksumOut);
      break;
    }
  }
}

async function loadRecords(
  config: Config,
  col: string,
  reader?: FirestoreReader,
): Promise<unknown[]> {
  // Nombres de fixture pueden diferir de la coleccion logica.
  const fixtureMap: Record<string, FixtureName> = {
    'stock_snapshots': 'stock_snapshots',
    'client_buyer_stats': 'client_buyer_stats',
    'forecast': 'forecast_runs',
    'forecast_config': 'forecast_config',
    'targets': 'targets',
    'target_altas': 'target_altas',
    'visits': 'visits',
    'tasks': 'tasks',
    'notifications': 'notifications',
    'vendedores': 'vendedores',
    'clientes': 'clientes',
    'productos': 'productos',
    'pedidos': 'pedidos',
  };

  if (config.source === 'fixtures') {
    const fname = fixtureMap[col];
    if (!fname) throw new Error(`fixture no definida para ${col}`);
    return loadFixture<unknown>(fname);
  }

  if (reader) {
    return reader.listCollection<unknown>(col);
  }
  if (config.source === 'firestore') {
    const r = createFirestoreReader(config.project ?? '');
    return r.listCollection<unknown>(col);
  }
  throw new Error(`loadRecords no soporta source=${config.source} sin reader inyectado`);
}

async function logResult(
  logger: Logger,
  runId: string,
  collection: string,
  started: Date,
  countIn: number,
  countOut: number,
  skipped: number,
  checksumIn: string,
  checksumOut: string,
): Promise<void> {
  await logger.log({
    runId,
    collection,
    op: 'migrate',
    severity: skipped > 0 ? 'WARN' : 'INFO',
    message: `in=${countIn} out=${countOut} skipped=${skipped}`,
    countFs: countIn,
    countPg: countOut,
    skippedCount: skipped,
    checksumFs: checksumIn,
    checksumPg: checksumOut,
    startedAt: started,
    endedAt: new Date(),
  });
}

// Fallback for direct tsx run.
if (typeof process !== 'undefined' && process.argv && process.argv[1] && /f8-migrate\.ts$/.test(process.argv[1])) {
  void main(process.argv.slice(2)).then((code: number) => {
    process.exit(code);
  });
}

export { main, loadRecords };
