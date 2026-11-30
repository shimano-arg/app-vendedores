/**
 * F8 migrate CLI entry point.
 *
 * Dry-run por default. Para correr en modo real:
 *   pnpm f8-migrate --source=fixtures --commit
 *
 * No toca BigQuery. No escribe a Firestore. No alcanza prod sin autorizacion
 * explicita (ver F8_MIGRACION_DATOS_DISENO.md §14).
 */

import { randomUUID } from 'node:crypto';
import { parseArgs, type Config } from './config.js';
import { createStdoutLogger, type Logger } from './logger.js';
import { createFirestoreReader } from './firestore-reader.js';
import { loadFixture } from './fixtures-loader.js';
import { migrateProductos, type ProductoPg } from './collections/productos.js';
import { migrateClientes, transformClientes, type ClientePg } from './collections/clientes.js';
import { migrateVendedores, transformVendedores, type VendedorPg } from './collections/vendedores.js';
import {
  migratePedidos,
  type PedidoPg,
  type PedidoLineaPg,
  type Lookups,
} from './collections/pedidos.js';
import { migrateStock, type StockSnapshotPg } from './collections/stock-snapshots.js';

const ALL_COLLECTIONS = [
  'vendedores',
  'clientes',
  'productos',
  'pedidos',
  'stock_snapshots',
] as const;

async function main(argv: readonly string[]): Promise<number> {
  const config = parseArgs(argv);
  const runId = randomUUID();
  const logger = createStdoutLogger();

  await logger.log({
    runId,
    collection: '_run',
    op: 'migrate',
    severity: 'INFO',
    message: `F8 start source=${config.source} mode=${config.mode} project=${config.project ?? '-'}`,
    startedAt: new Date(),
    endedAt: new Date(),
  });

  const toRun = (config.only ?? [...ALL_COLLECTIONS]).filter((c) =>
    ALL_COLLECTIONS.includes(c as (typeof ALL_COLLECTIONS)[number]),
  );

  // Prototipo: writers no-op. Un segundo pase cablea Kysely contra PG.
  const writers = makeNoopWriters();

  // Lookups vacios en prototipo; en real se poblarian de PG tras migrar vendedores/clientes.
  const lookups: Lookups = {
    vendedoresById: new Set<string>(),
    clientesByCardCode: new Map<string, string>(),
  };

  for (const col of toRun) {
    const started = new Date();
    try {
      const records = await loadRecords(config, col);
      switch (col) {
        case 'vendedores': {
          // Poblamos lookups antes del migrate para que pedidos pueda validar FKs.
          const pre = transformVendedores(records);
          for (const r of pre.rows) lookups.vendedoresById.add(r.id);
          const res = await migrateVendedores(records, writers.vendedores, {
            commit: config.mode === 'commit',
          });
          await logResult(logger, runId, col, started, res.countIn, res.countOut, res.skippedCount, res.checksumIn, res.checksumOut);
          break;
        }
        case 'clientes': {
          const pre = transformClientes(records);
          for (const r of pre.rows) {
            if (r.card_code) lookups.clientesByCardCode.set(r.card_code, r.id);
          }
          const res = await migrateClientes(records, writers.clientes, {
            commit: config.mode === 'commit',
          });
          await logResult(logger, runId, col, started, res.countIn, res.countOut, res.skippedCount, res.checksumIn, res.checksumOut);
          break;
        }
        case 'productos': {
          const res = await migrateProductos(records, writers.productos, {
            commit: config.mode === 'commit',
          });
          await logResult(logger, runId, col, started, res.countIn, res.countOut, res.skippedCount, res.checksumIn, res.checksumOut);
          break;
        }
        case 'pedidos': {
          const res = await migratePedidos(records, lookups, writers.pedidos, {
            commit: config.mode === 'commit',
            genUuid: () => randomUUID(),
          });
          await logResult(logger, runId, col, started, res.countIn, res.countOutHeader, res.skippedCount, res.checksumIn, res.checksumOutHeader);
          break;
        }
        case 'stock_snapshots': {
          const res = await migrateStock(records, writers.stock, {
            commit: config.mode === 'commit',
          });
          await logResult(logger, runId, col, started, res.countIn, res.countOut, res.skippedCount, res.checksumIn, res.checksumOut);
          break;
        }
      }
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
      return 2;
    }
  }

  await logger.log({
    runId,
    collection: '_run',
    op: 'post_check',
    severity: 'INFO',
    message: 'F8 end OK',
    startedAt: new Date(),
    endedAt: new Date(),
  });
  return 0;
}

async function loadRecords(config: Config, col: string): Promise<unknown[]> {
  if (config.source === 'fixtures') {
    // Mapea nombre de collection a nombre de fixture.
    const fixtureName = col === 'stock_snapshots' ? 'stock_snapshots' : col;
    return loadFixture<unknown>(fixtureName as never);
  }
  const reader = createFirestoreReader(config.project ?? '');
  return reader.listCollection<unknown>(col);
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

// Writers no-op para prototipo. Devuelven inmediatamente sin tocar PG.
function makeNoopWriters(): {
  productos: { upsertMany: (rows: ProductoPg[]) => Promise<void> };
  clientes: { upsertMany: (rows: ClientePg[]) => Promise<void> };
  vendedores: { upsertMany: (rows: VendedorPg[]) => Promise<void> };
  pedidos: {
    upsertHeader: (rows: PedidoPg[]) => Promise<void>;
    upsertLineas: (rows: PedidoLineaPg[]) => Promise<void>;
  };
  stock: { upsertMany: (rows: StockSnapshotPg[]) => Promise<void> };
} {
  return {
    productos: { upsertMany: async () => {} },
    clientes: { upsertMany: async () => {} },
    vendedores: { upsertMany: async () => {} },
    pedidos: { upsertHeader: async () => {}, upsertLineas: async () => {} },
    stock: { upsertMany: async () => {} },
  };
}

// Entry point when run via tsx. Always run main when this file is the script;
// tsx hoists file execution without setting import.meta reliably on Windows.
void main(process.argv.slice(2)).then((code: number) => {
  process.exit(code);
});

export { main };
