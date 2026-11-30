import { z } from 'zod';

/**
 * R15 Bloque C §9 — Exportaciones (módulo 18).
 *
 * Port del legacy:
 *   - `src/pure/csv-serializer.js`    (csvEscape, csvRow, buildCsv, fmt)
 *   - `src/pure/export-scope.js`      (scoping por rol)
 *   - `src/pure/backorder-export-rows.js`, `waitlist-export-rows.js`, etc.
 *
 * Convenciones (feedback usuario):
 *   - **NUNCA abreviar montos**: `$1,234,567.89`, no `$1.23M`. Separador miles
 *     obligatorio. Helper `fmtARS` lo asegura.
 *   - RFC 4180 CSV: `","` separador, `"` quote, `"\"\""` escape, `\r\n` EOL.
 *   - Fechas: ISO 8601 UTC con `Z`.
 *   - Encoding UTF-8 con BOM opcional (cliente puede pedirlo).
 *   - Filename: `pedidos_{vendedor|all}_{YYYYMMDD}.csv`.
 */

// ===============================================================
// Formato soportado
// ===============================================================

export const ExportFormatEnum = z.enum(['csv', 'xlsx']);
export type ExportFormat = z.infer<typeof ExportFormatEnum>;

// ===============================================================
// Query params — exports de pedidos
// ===============================================================

export const ExportPedidosQuerySchema = z.object({
  format: ExportFormatEnum.default('csv'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  vendedor: z.string().min(1).max(64).optional(),
  state: z
    .enum(['draft', 'pending', 'confirmed', 'backorder', 'invoiced', 'cancelled'])
    .optional(),
  withBom: z.coerce.boolean().default(false),
});
export type ExportPedidosQuery = z.infer<typeof ExportPedidosQuerySchema>;

export const ExportStockQuerySchema = z.object({
  format: ExportFormatEnum.default('csv'),
  deposito: z.string().min(1).max(32).default('11'),
  withBom: z.coerce.boolean().default(false),
});
export type ExportStockQuery = z.infer<typeof ExportStockQuerySchema>;

// ===============================================================
// Row shapes (output canónico del serializer)
// ===============================================================

/**
 * 1 fila por línea de pedido (flatten). Replica el header en cada línea para
 * compatibilidad con pipelines ML downstream (ver `DATASET_SCHEMAS.pedidos`
 * en csv-serializer.js legacy).
 */
export const PedidoExportRowSchema = z.object({
  pedido_id: z.string(),
  order_number: z.number().int().nullable(),
  vendedor_id: z.string(),
  cliente_id: z.string(),
  state: z.string(),
  doc_num: z.number().int().nullable(),
  source: z.string(),
  confirmed_at: z.string().nullable(),
  created_at: z.string(),
  line_index: z.number().int().nonnegative(),
  line_sku: z.string(),
  line_cantidad: z.number().int().nonnegative(),
  line_qty_open: z.number().int().nonnegative(),
  line_qty_invoiced: z.number().int().nonnegative(),
  line_qty_cancelled: z.number().int().nonnegative(),
  line_estado: z.string(),
  line_precio_unitario_ars: z.number().nonnegative(),
  line_subtotal_bruto_ars: z.number().nonnegative(),
});
export type PedidoExportRow = z.infer<typeof PedidoExportRowSchema>;

export const StockExportRowSchema = z.object({
  sku: z.string(),
  deposito: z.string(),
  libre: z.number().int(),
  reservado: z.number().int(),
  libre_transito: z.number().int(),
  as_of: z.string(),
});
export type StockExportRow = z.infer<typeof StockExportRowSchema>;

// ===============================================================
// Helpers de formato (puros, testeables)
// ===============================================================

/**
 * Formatea un monto ARS con separador miles y sin abreviaciones.
 * Reglas (feedback usuario 2026-11-17):
 *   - NUNCA "$1.23M" o "$1k".
 *   - Siempre "$ 1.234.567,89" (locale es-AR).
 *   - 2 decimales fijos.
 *   - Signo negativo preservado: "$ -100,00".
 */
export function fmtARS(n: number): string {
  if (!Number.isFinite(n)) return '';
  const abs = Math.abs(n);
  const neg = n < 0;
  const [intPart, decPart] = abs.toFixed(2).split('.') as [string, string];
  // Separador miles con '.' (es-AR).
  const intWithSep = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `$ ${neg ? '-' : ''}${intWithSep},${decPart}`;
}

/**
 * Escapa un valor string para CSV RFC 4180.
 * Wrappea con "..." si contiene `,`, `"`, `\r` o `\n`.
 * Escapa `"` → `""`.
 */
export function csvEscape(s: unknown): string {
  if (s === null || s === undefined) return '';
  const str = String(s);
  if (str === '') return '';
  if (/[",\r\n]/.test(str)) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

/**
 * Convierte un array de valores en una línea CSV.
 */
export function csvRow(fields: readonly unknown[]): string {
  return fields.map((f) => csvEscape(csvValueToString(f))).join(',');
}

/**
 * Convierte un valor JS a string para CSV (tipos primitivos + Date).
 */
export function csvValueToString(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString();
  try {
    return JSON.stringify(v);
  } catch {
    return '';
  }
}

/**
 * Construye un CSV completo (header + N rows).
 * EOL = `\r\n` (RFC 4180).
 * Devuelve siempre con newline final.
 */
export function buildCsv(columns: readonly string[], rows: readonly (readonly unknown[])[]): string {
  const header = columns.map(csvEscape).join(',');
  if (rows.length === 0) return header + '\r\n';
  const body = rows.map(csvRow).join('\r\n');
  return header + '\r\n' + body + '\r\n';
}

/**
 * Agrega BOM UTF-8 al principio (para Excel Windows).
 */
export function withUtf8Bom(csv: string): string {
  return '﻿' + csv;
}

/**
 * Columnas canónicas de export pedidos.
 */
export const PEDIDO_EXPORT_COLUMNS: readonly string[] = [
  'pedido_id',
  'order_number',
  'vendedor_id',
  'cliente_id',
  'state',
  'doc_num',
  'source',
  'confirmed_at',
  'created_at',
  'line_index',
  'line_sku',
  'line_cantidad',
  'line_qty_open',
  'line_qty_invoiced',
  'line_qty_cancelled',
  'line_estado',
  'line_precio_unitario_ars',
  'line_subtotal_bruto_ars',
];

export const STOCK_EXPORT_COLUMNS: readonly string[] = [
  'sku',
  'deposito',
  'libre',
  'reservado',
  'libre_transito',
  'as_of',
];

/**
 * Convierte una PedidoExportRow en un array de valores en el orden
 * canónico de `PEDIDO_EXPORT_COLUMNS`.
 */
export function pedidoRowToTuple(r: PedidoExportRow): readonly unknown[] {
  return [
    r.pedido_id,
    r.order_number,
    r.vendedor_id,
    r.cliente_id,
    r.state,
    r.doc_num,
    r.source,
    r.confirmed_at,
    r.created_at,
    r.line_index,
    r.line_sku,
    r.line_cantidad,
    r.line_qty_open,
    r.line_qty_invoiced,
    r.line_qty_cancelled,
    r.line_estado,
    r.line_precio_unitario_ars,
    r.line_subtotal_bruto_ars,
  ];
}

export function stockRowToTuple(r: StockExportRow): readonly unknown[] {
  return [r.sku, r.deposito, r.libre, r.reservado, r.libre_transito, r.as_of];
}

/**
 * Construye un filename canónico para el export.
 */
export function buildExportFilename(opts: {
  readonly entity: 'pedidos' | 'stock';
  readonly vendedor?: string | null;
  readonly format: ExportFormat;
  readonly nowIso?: string;
}): string {
  const now = opts.nowIso ? new Date(opts.nowIso) : new Date();
  const yyyy = String(now.getUTCFullYear()).padStart(4, '0');
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const slug = (opts.vendedor ?? 'all')
    .toString()
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '_')
    .slice(0, 48) || 'all';
  const ext = opts.format === 'xlsx' ? 'xlsx' : 'csv';
  return `${opts.entity}_${slug}_${yyyy}${mm}${dd}.${ext}`;
}

/**
 * Content-Type por formato.
 */
export function contentTypeFor(format: ExportFormat): string {
  if (format === 'xlsx') {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  return 'text/csv; charset=utf-8';
}
