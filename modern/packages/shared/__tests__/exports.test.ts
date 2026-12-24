import { describe, it, expect } from 'vitest';
import {
  ExportFormatEnum,
  ExportPedidosQuerySchema,
  ExportStockQuerySchema,
  PedidoExportRowSchema,
  fmtARS,
  csvEscape,
  csvRow,
  csvValueToString,
  buildCsv,
  withUtf8Bom,
  PEDIDO_EXPORT_COLUMNS,
  STOCK_EXPORT_COLUMNS,
  pedidoRowToTuple,
  stockRowToTuple,
  buildExportFilename,
  contentTypeFor,
} from '../src/exports.js';

describe('fmtARS (nunca abrevia)', () => {
  it('formatea miles con punto y decimales con coma', () => {
    expect(fmtARS(1234567.89)).toBe('$ 1.234.567,89');
  });
  it('monto chico', () => {
    expect(fmtARS(100)).toBe('$ 100,00');
  });
  it('monto cero', () => {
    expect(fmtARS(0)).toBe('$ 0,00');
  });
  it('monto negativo preserva signo', () => {
    expect(fmtARS(-5000)).toBe('$ -5.000,00');
  });
  it('monto grande no se abrevia a "M"', () => {
    expect(fmtARS(146910000)).toBe('$ 146.910.000,00');
    expect(fmtARS(146910000)).not.toContain('M');
    expect(fmtARS(146910000)).not.toContain('k');
  });
  it('NaN/Infinity → string vacío', () => {
    expect(fmtARS(Number.NaN)).toBe('');
    expect(fmtARS(Number.POSITIVE_INFINITY)).toBe('');
  });
});

describe('csvEscape (RFC 4180)', () => {
  it('sin caracteres especiales: sin quote', () => {
    expect(csvEscape('hola')).toBe('hola');
  });
  it('string vacío → vacío', () => {
    expect(csvEscape('')).toBe('');
  });
  it('null/undefined → vacío', () => {
    expect(csvEscape(null)).toBe('');
    expect(csvEscape(undefined)).toBe('');
  });
  it('coma → wrap en quotes', () => {
    expect(csvEscape('a,b')).toBe('"a,b"');
  });
  it('quote → escapado y wrap', () => {
    expect(csvEscape('a"b')).toBe('"a""b"');
  });
  it('newline → wrap', () => {
    expect(csvEscape('a\nb')).toBe('"a\nb"');
    expect(csvEscape('a\r\nb')).toBe('"a\r\nb"');
  });
});

describe('csvRow + csvValueToString', () => {
  it('row simple', () => {
    expect(csvRow(['a', 1, true])).toBe('a,1,true');
  });
  it('null preservado como vacío', () => {
    expect(csvRow(['a', null, 'c'])).toBe('a,,c');
  });
  it('Date → ISO 8601 Z', () => {
    const d = new Date('2026-11-30T12:00:00.000Z');
    expect(csvValueToString(d)).toBe('2026-11-30T12:00:00.000Z');
  });
  it('NaN → vacío', () => {
    expect(csvValueToString(Number.NaN)).toBe('');
  });
});

describe('buildCsv (header + rows)', () => {
  it('header-only si no hay rows', () => {
    const csv = buildCsv(['a', 'b'], []);
    expect(csv).toBe('a,b\r\n');
  });
  it('header + 2 rows CRLF', () => {
    const csv = buildCsv(['a', 'b'], [[1, 2], [3, 4]]);
    expect(csv).toBe('a,b\r\n1,2\r\n3,4\r\n');
  });
  it('header con comas → escapado', () => {
    const csv = buildCsv(['nombre', 'descripción, breve'], [['x', 'y']]);
    expect(csv.split('\r\n')[0]).toBe('nombre,"descripción, breve"');
  });
});

describe('withUtf8Bom', () => {
  it('agrega BOM al inicio', () => {
    const csv = 'a,b\r\n';
    const withBom = withUtf8Bom(csv);
    expect(withBom.charCodeAt(0)).toBe(0xfeff);
    expect(withBom.slice(1)).toBe(csv);
  });
});

describe('PEDIDO_EXPORT_COLUMNS', () => {
  it('schema estable (18 columnas)', () => {
    expect(PEDIDO_EXPORT_COLUMNS).toHaveLength(18);
    expect(PEDIDO_EXPORT_COLUMNS[0]).toBe('pedido_id');
    expect(PEDIDO_EXPORT_COLUMNS[PEDIDO_EXPORT_COLUMNS.length - 1]).toBe('line_subtotal_bruto_ars');
  });
});

describe('STOCK_EXPORT_COLUMNS', () => {
  it('schema estable (6 columnas)', () => {
    expect(STOCK_EXPORT_COLUMNS).toEqual([
      'sku',
      'deposito',
      'libre',
      'reservado',
      'libre_transito',
      'as_of',
    ]);
  });
});

describe('pedidoRowToTuple', () => {
  it('ordena según PEDIDO_EXPORT_COLUMNS', () => {
    const r: Parameters<typeof pedidoRowToTuple>[0] = {
      pedido_id: 'p1',
      order_number: 100001,
      vendedor_id: 'v1',
      cliente_id: 'c1',
      state: 'confirmed',
      doc_num: null,
      source: 'app',
      confirmed_at: '2026-11-30T12:00:00.000Z',
      created_at: '2026-11-30T10:00:00.000Z',
      line_index: 0,
      line_sku: 'SKU-001',
      line_cantidad: 5,
      line_qty_open: 5,
      line_qty_invoiced: 0,
      line_qty_cancelled: 0,
      line_estado: 'confirmed',
      line_precio_unitario_ars: 100.5,
      line_subtotal_bruto_ars: 502.5,
    };
    const tuple = pedidoRowToTuple(r);
    expect(tuple.length).toBe(PEDIDO_EXPORT_COLUMNS.length);
    expect(tuple[0]).toBe('p1');
    expect(tuple[PEDIDO_EXPORT_COLUMNS.length - 1]).toBe(502.5);
  });
});

describe('stockRowToTuple', () => {
  it('orden correcto', () => {
    const t = stockRowToTuple({
      sku: 'SKU-001',
      deposito: '11',
      libre: 100,
      reservado: 5,
      libre_transito: 20,
      as_of: '2026-11-30T12:00:00.000Z',
    });
    expect(t).toEqual(['SKU-001', '11', 100, 5, 20, '2026-11-30T12:00:00.000Z']);
  });
});

describe('ExportPedidosQuerySchema', () => {
  it('format default csv', () => {
    const r = ExportPedidosQuerySchema.safeParse({});
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.format).toBe('csv');
      expect(r.data.withBom).toBe(false);
    }
  });
  it('acepta xlsx + withBom coerced', () => {
    const r = ExportPedidosQuerySchema.safeParse({ format: 'xlsx', withBom: 'true' });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.format).toBe('xlsx');
      expect(r.data.withBom).toBe(true);
    }
  });
  it('rechaza state no válido', () => {
    expect(
      ExportPedidosQuerySchema.safeParse({ state: 'unknown' }).success,
    ).toBe(false);
  });
});

describe('ExportStockQuerySchema', () => {
  it('deposito default = 11', () => {
    const r = ExportStockQuerySchema.safeParse({});
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.deposito).toBe('11');
  });
});

describe('ExportFormatEnum', () => {
  it('acepta csv + xlsx', () => {
    expect(ExportFormatEnum.safeParse('csv').success).toBe(true);
    expect(ExportFormatEnum.safeParse('xlsx').success).toBe(true);
  });
  it('rechaza json', () => {
    expect(ExportFormatEnum.safeParse('json').success).toBe(false);
  });
});

describe('buildExportFilename', () => {
  it('pedidos con vendedor', () => {
    const f = buildExportFilename({
      entity: 'pedidos',
      vendedor: 'VENDEDOR-1',
      format: 'csv',
      nowIso: '2026-11-30T00:00:00.000Z',
    });
    expect(f).toBe('pedidos_vendedor-1_20261130.csv');
  });
  it('pedidos sin vendedor (admin all)', () => {
    const f = buildExportFilename({
      entity: 'pedidos',
      vendedor: null,
      format: 'xlsx',
      nowIso: '2026-11-30T00:00:00.000Z',
    });
    expect(f).toBe('pedidos_all_20261130.xlsx');
  });
  it('slug sanitiza caracteres especiales', () => {
    const f = buildExportFilename({
      entity: 'stock',
      vendedor: 'Pachi Naba!',
      format: 'csv',
      nowIso: '2026-11-30T00:00:00.000Z',
    });
    expect(f).toBe('stock_pachi_naba__20261130.csv');
  });
});

describe('contentTypeFor', () => {
  it('csv → text/csv', () => {
    expect(contentTypeFor('csv')).toBe('text/csv; charset=utf-8');
  });
  it('xlsx → spreadsheetml', () => {
    expect(contentTypeFor('xlsx')).toContain('spreadsheetml');
  });
});

describe('PedidoExportRowSchema', () => {
  it('ok con row mínima', () => {
    const r = PedidoExportRowSchema.safeParse({
      pedido_id: 'p1',
      order_number: null,
      vendedor_id: 'v1',
      cliente_id: 'c1',
      state: 'pending',
      doc_num: null,
      source: 'app',
      confirmed_at: null,
      created_at: '2026-11-30T10:00:00.000Z',
      line_index: 0,
      line_sku: 'SKU-001',
      line_cantidad: 1,
      line_qty_open: 1,
      line_qty_invoiced: 0,
      line_qty_cancelled: 0,
      line_estado: 'pending',
      line_precio_unitario_ars: 0,
      line_subtotal_bruto_ars: 0,
    });
    expect(r.success).toBe(true);
  });
  it('rechaza line_precio negativo', () => {
    const r = PedidoExportRowSchema.safeParse({
      pedido_id: 'p1',
      order_number: null,
      vendedor_id: 'v1',
      cliente_id: 'c1',
      state: 'pending',
      doc_num: null,
      source: 'app',
      confirmed_at: null,
      created_at: '2026-11-30T10:00:00.000Z',
      line_index: 0,
      line_sku: 'SKU-001',
      line_cantidad: 1,
      line_qty_open: 1,
      line_qty_invoiced: 0,
      line_qty_cancelled: 0,
      line_estado: 'pending',
      line_precio_unitario_ars: -1,
      line_subtotal_bruto_ars: 0,
    });
    expect(r.success).toBe(false);
  });
});
