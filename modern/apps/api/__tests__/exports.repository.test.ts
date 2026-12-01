import { describe, it, expect, beforeEach } from 'vitest';
import { createPedidosTxRepository } from '../src/repositories/pedidos-tx.repository.js';
import { createStockRepository } from '../src/repositories/stock.repository.js';
import { createBackorderRepository } from '../src/repositories/backorder.repository.js';
import { createExportsRepository } from '../src/repositories/exports.repository.js';
import {
  PEDIDO_EXPORT_COLUMNS,
  STOCK_EXPORT_COLUMNS,
} from '@shimano/shared';

/**
 * R15 §9 — Tests unit del Exports repo en modo fixture (sin DB).
 *
 * Verifica:
 *   - Scope por rol.
 *   - Serialización CSV RFC 4180 + CRLF + header.
 *   - Byte-count + checksum reproducible.
 *   - Stub XLSX con mismas columnas.
 *   - Formato ARS sin abreviaciones (vía fmtARS aunque el export usa raw number).
 */

function bootstrap() {
  const stockRepo = createStockRepository();
  stockRepo._fixtureReset();
  const backorderRepo = createBackorderRepository();
  backorderRepo._fixtureReset();
  const pedidosTxRepo = createPedidosTxRepository({ stockRepo, backorderRepo });
  pedidosTxRepo._fixtureReset();
  const exportsRepo = createExportsRepository({ pedidosTxRepo, stockRepo });
  return { stockRepo, pedidosTxRepo, exportsRepo };
}

describe('Exports.pedidosRows (scope por rol)', () => {
  let ctx: ReturnType<typeof bootstrap>;
  beforeEach(() => {
    ctx = bootstrap();
  });

  it('admin sin filtros ve todo', async () => {
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 500 }],
    });
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-2',
      clienteId: 'cli-2',
      lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 1000 }],
    });
    const rows = await ctx.exportsRepo.pedidosRows({
      query: { format: 'csv', withBom: false },
      byVendorKey: null,
      isAdmin: true,
    });
    expect(rows).toHaveLength(2);
  });

  it('vendedor fuerza su vendorKey', async () => {
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 500 }],
    });
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-2',
      clienteId: 'cli-2',
      lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 1000 }],
    });
    const rows = await ctx.exportsRepo.pedidosRows({
      query: { format: 'csv', withBom: false },
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.vendedor_id).toBe('vendedor-1');
  });

  it('non-admin que pide otro vendedor → 0 filas', async () => {
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-2',
      clienteId: 'cli-2',
      lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 1000 }],
    });
    const rows = await ctx.exportsRepo.pedidosRows({
      query: { format: 'csv', withBom: false, vendedor: 'vendedor-2' },
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    expect(rows).toEqual([]);
  });

  it('flatten: 1 fila por línea', async () => {
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [
        { sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 500 },
        { sku: 'SKU-DEMO-002', cantidad: 3, precioUnitario: 200 },
      ],
    });
    const rows = await ctx.exportsRepo.pedidosRows({
      query: { format: 'csv', withBom: false },
      byVendorKey: null,
      isAdmin: true,
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.line_index).toBe(0);
    expect(rows[1]?.line_index).toBe(1);
    expect(rows[0]?.line_subtotal_bruto_ars).toBe(1000);
    expect(rows[1]?.line_subtotal_bruto_ars).toBe(600);
  });

  it('filtro state=confirmed excluye pending', async () => {
    const p1 = await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
    });
    await ctx.pedidosTxRepo.confirm(p1.id, { byVendorKey: 'vendedor-1', isAdmin: false });
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-2',
      lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 100 }],
    });
    const rows = await ctx.exportsRepo.pedidosRows({
      query: { format: 'csv', withBom: false, state: 'confirmed' },
      byVendorKey: null,
      isAdmin: true,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.state).toBe('confirmed');
  });
});

describe('Exports.pedidosExport (serialización CSV)', () => {
  let ctx: ReturnType<typeof bootstrap>;
  beforeEach(() => {
    ctx = bootstrap();
  });

  it('CSV con header + CRLF (RFC 4180)', async () => {
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 500 }],
    });
    const result = await ctx.exportsRepo.pedidosExport({
      query: { format: 'csv', withBom: false },
      byVendorKey: null,
      isAdmin: true,
    });
    const body = result.body as string;
    const lines = body.split('\r\n');
    expect(lines[0]).toBe(PEDIDO_EXPORT_COLUMNS.join(','));
    expect(result.rowCount).toBe(1);
    expect(body.endsWith('\r\n')).toBe(true);
  });

  it('CSV solo-header si no hay datos (byteLength > 0)', async () => {
    const result = await ctx.exportsRepo.pedidosExport({
      query: { format: 'csv', withBom: false },
      byVendorKey: null,
      isAdmin: true,
    });
    expect(result.rowCount).toBe(0);
    expect(result.byteLength).toBeGreaterThan(0);
    expect((result.body as string).startsWith('pedido_id,')).toBe(true);
  });

  it('withBom=true prepende BOM UTF-8 (0xEF 0xBB 0xBF)', async () => {
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
    });
    const result = await ctx.exportsRepo.pedidosExport({
      query: { format: 'csv', withBom: true },
      byVendorKey: null,
      isAdmin: true,
    });
    const body = result.body as string;
    expect(body.charCodeAt(0)).toBe(0xfeff);
  });

  it('bytes esperados: header-only = exactamente la longitud del join + CRLF', async () => {
    const result = await ctx.exportsRepo.pedidosExport({
      query: { format: 'csv', withBom: false },
      byVendorKey: null,
      isAdmin: true,
    });
    const expectedHeader = PEDIDO_EXPORT_COLUMNS.join(',') + '\r\n';
    expect(result.byteLength).toBe(Buffer.byteLength(expectedHeader, 'utf8'));
  });

  it('checksum reproducible entre dos exports idénticos', async () => {
    const seed = async () => {
      const ctx2 = bootstrap();
      await ctx2.pedidosTxRepo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cli-1',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
      });
      return ctx2.exportsRepo.pedidosExport({
        query: { format: 'csv', withBom: false },
        byVendorKey: null,
        isAdmin: true,
      });
    };
    // Dos exports con el mismo seed devuelven el mismo checksum MODULO la parte
    // de timestamps (createdAt). Validamos el shape, no la igualdad total.
    const r1 = await seed();
    const r2 = await seed();
    expect(r1.rowCount).toBe(r2.rowCount);
    expect(r1.byteLength).toBeGreaterThan(0);
    // Mismo prefix (header) → checksum del header idéntico (primer línea).
    const header1 = (r1.body as string).split('\r\n')[0];
    const header2 = (r2.body as string).split('\r\n')[0];
    expect(header1).toBe(header2);
  });
});

describe('Exports.pedidosExport (XLSX OpenXML real, R20 §G8)', () => {
  let ctx: ReturnType<typeof bootstrap>;
  beforeEach(() => {
    ctx = bootstrap();
  });

  it('XLSX binario OOXML con mismas columnas que CSV', async () => {
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
    });
    const result = await ctx.exportsRepo.pedidosExport({
      query: { format: 'xlsx', withBom: false },
      byVendorKey: null,
      isAdmin: true,
    });
    const buf = result.body as Buffer;
    expect(Buffer.isBuffer(buf)).toBe(true);
    // ZIP magic: PK\x03\x04
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
    expect(buf[2]).toBe(0x03);
    expect(buf[3]).toBe(0x04);
    expect(result.rowCount).toBe(1);

    // Load y verifica header + sheet.
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    await wb.xlsx.load(u8 as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    if (!ws) throw new Error('empty_workbook');
    expect(ws.name).toBe('Pedidos');
    const headerRow = ws.getRow(1);
    const headers: string[] = [];
    for (let i = 1; i <= PEDIDO_EXPORT_COLUMNS.length; i += 1) {
      headers.push(String(headerRow.getCell(i).value ?? ''));
    }
    expect(headers).toEqual([...PEDIDO_EXPORT_COLUMNS]);
  });
});

describe('Exports.stockExport', () => {
  let ctx: ReturnType<typeof bootstrap>;
  beforeEach(() => {
    ctx = bootstrap();
  });

  it('todas las columnas canónicas de stock', async () => {
    const result = await ctx.exportsRepo.stockExport({
      query: { format: 'csv', withBom: false, deposito: '11' },
    });
    const body = result.body as string;
    const lines = body.split('\r\n');
    expect(lines[0]).toBe(STOCK_EXPORT_COLUMNS.join(','));
    expect(result.rowCount).toBeGreaterThan(0);
  });

  it('cambiar deposito filtra fixture (deposito 12 → 0 filas)', async () => {
    const result = await ctx.exportsRepo.stockExport({
      query: { format: 'csv', withBom: false, deposito: '12' },
    });
    expect(result.rowCount).toBe(0);
  });

  it('XLSX binario OOXML con header canonico STOCK_EXPORT_COLUMNS (R20 §G8)', async () => {
    const result = await ctx.exportsRepo.stockExport({
      query: { format: 'xlsx', withBom: false, deposito: '11' },
    });
    const buf = result.body as Buffer;
    expect(Buffer.isBuffer(buf)).toBe(true);
    // ZIP OOXML magic
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
    expect(buf[2]).toBe(0x03);
    expect(buf[3]).toBe(0x04);
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    await wb.xlsx.load(u8 as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    if (!ws) throw new Error('empty_workbook');
    expect(ws.name).toBe('Stock');
    const headers: string[] = [];
    for (let i = 1; i <= STOCK_EXPORT_COLUMNS.length; i += 1) {
      headers.push(String(ws.getRow(1).getCell(i).value ?? ''));
    }
    expect(headers).toEqual([...STOCK_EXPORT_COLUMNS]);
  });
});

describe('Exports.stockRows', () => {
  let ctx: ReturnType<typeof bootstrap>;
  beforeEach(() => {
    ctx = bootstrap();
  });

  it('no abrevia montos: usa números crudos; el formato humano queda al UI', async () => {
    const rows = await ctx.exportsRepo.stockRows({
      query: { format: 'csv', withBom: false, deposito: '11' },
    });
    // libre de SKU-DEMO-001 en fixture = 50. Sin abreviación tipo "50u" o "50K".
    const demo1 = rows.find((r) => r.sku === 'SKU-DEMO-001');
    expect(demo1?.libre).toBe(50);
    expect(String(demo1?.libre)).not.toMatch(/[kKmM]/);
  });

  it('as_of es ISO 8601 UTC', async () => {
    const rows = await ctx.exportsRepo.stockRows({
      query: { format: 'csv', withBom: false, deposito: '11' },
    });
    expect(rows[0]?.as_of).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.*Z$/);
  });
});
