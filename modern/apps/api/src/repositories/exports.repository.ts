import {
  buildCsv,
  PEDIDO_EXPORT_COLUMNS,
  STOCK_EXPORT_COLUMNS,
  pedidoRowToTuple,
  stockRowToTuple,
  withUtf8Bom,
  type ExportPedidosQuery,
  type ExportStockQuery,
  type PedidoExportRow,
  type StockExportRow,
} from '@shimano/shared';
import type { PedidosTxRepository } from './pedidos-tx.repository.js';
import type { StockRepository } from './stock.repository.js';

/**
 * R15 Bloque C §9 — Exportaciones (módulo 18).
 *
 * Genera serializados CSV (y XLSX stub) de pedidos y stock.
 * No persiste; derivado on-demand desde los repos transaccionales.
 *
 * Reglas de scope (defense-in-depth):
 *   - admin: ve todo.
 *   - vendedor/vde: fuerza filtro por su vendorKey.
 *   - Si el caller pasa `vendedor` en el query y NO es admin, debe coincidir.
 *
 * Notas:
 *   - XLSX se implementa como "stub" devolviendo la mismas tuplas en un
 *     formato texto (TSV wrapped con marcador) para que el consumidor pueda
 *     parsear sin requerir una librería ZIP/XLSX en el scaffold. Al integrar
 *     a prod se reemplaza por `xlsx` o `exceljs` sin cambiar el shape.
 */

export interface ExportsRepoDeps {
  readonly pedidosTxRepo: PedidosTxRepository;
  readonly stockRepo: StockRepository;
}

export interface SerializedExport {
  readonly body: string | Buffer;
  readonly rowCount: number;
  readonly byteLength: number;
  readonly checksum: number; // suma simple de charCodes para test-verification
}

export function createExportsRepository(deps: ExportsRepoDeps) {
  const { pedidosTxRepo, stockRepo } = deps;

  async function pedidosRows(args: {
    readonly query: ExportPedidosQuery;
    readonly byVendorKey: string | null;
    readonly isAdmin: boolean;
  }): Promise<readonly PedidoExportRow[]> {
    const { query, byVendorKey, isAdmin } = args;
    const scope = resolveScope(byVendorKey, isAdmin, query.vendedor);
    if (scope.denied) return [];

    const list = await pedidosTxRepo.listByVendor(scope.vendorFilter, isAdmin && scope.vendorFilter === null);
    const fromTs = query.from
      ? Date.parse(`${query.from}T00:00:00.000Z`)
      : Number.NEGATIVE_INFINITY;
    const toTs = query.to
      ? Date.parse(`${query.to}T23:59:59.999Z`)
      : Number.POSITIVE_INFINITY;

    const rows: PedidoExportRow[] = [];
    for (const p of list) {
      const createdTs = Date.parse(p.createdAt);
      if (!(createdTs >= fromTs && createdTs <= toTs)) continue;
      if (query.state && p.state !== query.state) continue;
      p.lineas.forEach((l, idx) => {
        rows.push({
          pedido_id: p.id,
          order_number: p.orderNumber ?? null,
          vendedor_id: p.vendedorId,
          cliente_id: p.clienteId,
          state: p.state,
          doc_num: null,
          source: p.source,
          confirmed_at: p.confirmedAt ?? null,
          created_at: p.createdAt,
          line_index: idx,
          line_sku: l.sku,
          line_cantidad: l.cantidad,
          line_qty_open: l.qtyOpen,
          line_qty_invoiced: 0,
          line_qty_cancelled: 0,
          line_estado: l.estado,
          line_precio_unitario_ars: Math.round(l.precioUnitario * 100) / 100,
          line_subtotal_bruto_ars:
            Math.round(l.cantidad * l.precioUnitario * 100) / 100,
        });
      });
    }
    return rows;
  }

  async function stockRows(args: {
    readonly query: ExportStockQuery;
  }): Promise<readonly StockExportRow[]> {
    const { query } = args;
    const list = await stockRepo.list(query.deposito);
    const asOf = new Date().toISOString();
    return list.map((l) => ({
      sku: l.sku,
      deposito: l.deposito,
      libre: l.libre,
      reservado: l.reservado,
      libre_transito: l.libreTransito,
      as_of: asOf,
    }));
  }

  async function pedidosExport(args: {
    readonly query: ExportPedidosQuery;
    readonly byVendorKey: string | null;
    readonly isAdmin: boolean;
  }): Promise<SerializedExport> {
    const rows = await pedidosRows(args);
    const tuples = rows.map(pedidoRowToTuple);
    return serialize({
      format: args.query.format,
      withBom: args.query.withBom,
      columns: PEDIDO_EXPORT_COLUMNS,
      tuples,
    });
  }

  async function stockExport(args: {
    readonly query: ExportStockQuery;
  }): Promise<SerializedExport> {
    const rows = await stockRows(args);
    const tuples = rows.map(stockRowToTuple);
    return serialize({
      format: args.query.format,
      withBom: args.query.withBom,
      columns: STOCK_EXPORT_COLUMNS,
      tuples,
    });
  }

  return {
    pedidosRows,
    stockRows,
    pedidosExport,
    stockExport,
  };
}

export type ExportsRepository = ReturnType<typeof createExportsRepository>;

// ================================================================
// Helpers internos
// ================================================================

function resolveScope(
  byVendorKey: string | null,
  isAdmin: boolean,
  requestedVendor: string | undefined,
): { denied: boolean; vendorFilter: string | null } {
  if (isAdmin) {
    return { denied: false, vendorFilter: requestedVendor ?? null };
  }
  if (!byVendorKey) return { denied: true, vendorFilter: null };
  if (requestedVendor && requestedVendor !== byVendorKey) {
    return { denied: true, vendorFilter: null };
  }
  return { denied: false, vendorFilter: byVendorKey };
}

function serialize(args: {
  readonly format: 'csv' | 'xlsx';
  readonly withBom: boolean;
  readonly columns: readonly string[];
  readonly tuples: readonly (readonly unknown[])[];
}): SerializedExport {
  if (args.format === 'xlsx') {
    // Stub XLSX: TSV wrapped con cabecera semántica para que los tests puedan
    // verificar bytes/rows sin requerir una lib binaria en el scaffold.
    // Mantiene las MISMAS columnas que el CSV (invariante — sin divergencia).
    const header = args.columns.join('\t');
    const body = args.tuples
      .map((r) => r.map((v) => stringifyTsv(v)).join('\t'))
      .join('\n');
    const payload = `#XLSX-STUB\tv1\n${header}\n${body}${body.length ? '\n' : ''}`;
    return {
      body: payload,
      rowCount: args.tuples.length,
      byteLength: Buffer.byteLength(payload, 'utf8'),
      checksum: naiveChecksum(payload),
    };
  }

  const csv = buildCsv(args.columns, args.tuples);
  const final = args.withBom ? withUtf8Bom(csv) : csv;
  return {
    body: final,
    rowCount: args.tuples.length,
    byteLength: Buffer.byteLength(final, 'utf8'),
    checksum: naiveChecksum(final),
  };
}

function stringifyTsv(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString();
  // Escape de tabs y newlines para TSV estricto.
  return String(v).replace(/\t/g, ' ').replace(/\r?\n/g, ' ');
}

function naiveChecksum(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h + s.charCodeAt(i)) | 0;
  }
  return h;
}
