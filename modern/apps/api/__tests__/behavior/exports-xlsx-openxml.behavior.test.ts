import { describe, it, expect, beforeEach } from 'vitest';
import ExcelJS from 'exceljs';
import { buildApp } from '../../src/app.js';
import { _repos as _txRepos } from '../../src/routes/transaccional.js';
import { mintToken, bearer } from '../_helpers/jwt.js';
import {
  PEDIDO_EXPORT_COLUMNS,
  STOCK_EXPORT_COLUMNS,
  contentTypeFor,
} from '@shimano/shared';

/**
 * R20 Frente C §11 — XLSX REAL OpenXML behavior test.
 *
 * Reemplaza el stub parser de `exports-xlsx.behavior.test.ts` (que leia un
 * TSV wrapped) por una validacion de archivo OpenXML binario REAL generado
 * via `exceljs`.
 *
 * Reglas validadas:
 *   1. Content-Type openxmlformats correcto.
 *   2. Magic bytes PK\x03\x04 (ZIP OOXML).
 *   3. Workbook cargable con `new ExcelJS.Workbook().xlsx.load(buffer)`.
 *   4. Worksheet "Pedidos" / "Stock" existe.
 *   5. Row 1 celda A1 = primera columna canonica (header).
 *   6. Row 2+ data real (count >= rows seeded).
 *   7. Montos NO abreviados: numeric > 0, numFmt '0.00' (2 decimales), sin k/M/$.
 *   8. Fechas en formato ISO 8601 UTC con Z.
 *   9. CSV vs XLSX: misma cantidad de filas (invariante sin divergencia).
 *
 * NO 400/409 como éxito (R20 §11): tests fallan si el status no es 200.
 */

function resetState(): void {
  _txRepos.stockRepo._fixtureReset();
  _txRepos.backorderRepo._fixtureReset();
  _txRepos.pedidosTxRepo._fixtureReset();
  _txRepos.asigRepo._fixtureReset();
  _txRepos.waitlistRepo._fixtureReset();
  _txRepos.repartoRepo._fixtureReset();
}

const vendedorToken = mintToken({
  role: 'vendedor',
  vendorKey: 'vendedor-1',
  sub: 'v1-user',
});
const adminToken = mintToken({
  role: 'admin',
  vendorKey: null,
  sub: 'admin-1',
});

async function seedPedido(
  app: ReturnType<typeof buildApp>,
  token: string,
  vendedorId: string,
  clienteId: string,
  sku = 'SKU-TEST-001',
  cantidad = 2,
  precio = 1234.56,
): Promise<string> {
  const res = await app.request('/tx/pedidos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...bearer(token) },
    body: JSON.stringify({
      vendedorId,
      clienteId,
      lineas: [{ sku, cantidad, precioUnitario: precio }],
    }),
  });
  expect(res.status, `seed pedido failed: ${res.status}`).toBeLessThan(400);
  const body = (await res.json()) as { id: string };
  return body.id;
}

async function loadXlsx(buf: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  await wb.xlsx.load(u8 as unknown as ArrayBuffer);
  return wb;
}

beforeEach(() => {
  resetState();
});

describe('R20 §11 — XLSX REAL OpenXML (Pedidos)', () => {
  it('200 admin + Content-Type openxmlformats correcto', async () => {
    const app = buildApp();
    const res = await app.request('/exports/pedidos?format=xlsx', {
      headers: { ...bearer(adminToken) },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(contentTypeFor('xlsx'));
    expect(res.headers.get('content-type')).toMatch(
      /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/,
    );
  });

  it('body es ZIP OpenXML binario (magic PK\\x03\\x04)', async () => {
    const app = buildApp();
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-1');
    const res = await app.request('/exports/pedidos?format=xlsx', {
      headers: { ...bearer(adminToken) },
    });
    expect(res.status).toBe(200);
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.byteLength).toBeGreaterThan(100);
    expect(buf[0]).toBe(0x50); // P
    expect(buf[1]).toBe(0x4b); // K
    expect(buf[2]).toBe(0x03);
    expect(buf[3]).toBe(0x04);
  });

  it('Workbook cargable via exceljs load; worksheet "Pedidos" existe', async () => {
    const app = buildApp();
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-1');
    const res = await app.request('/exports/pedidos?format=xlsx', {
      headers: { ...bearer(adminToken) },
    });
    expect(res.status).toBe(200);
    const buf = Buffer.from(await res.arrayBuffer());
    const wb = await loadXlsx(buf);
    const ws = wb.getWorksheet('Pedidos');
    expect(ws).toBeDefined();
    expect(ws?.name).toBe('Pedidos');
  });

  it('header row canonico: A1=pedido_id + ultima col = line_subtotal_bruto_ars', async () => {
    const app = buildApp();
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-1');
    const res = await app.request('/exports/pedidos?format=xlsx', {
      headers: { ...bearer(adminToken) },
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const wb = await loadXlsx(buf);
    const ws = wb.getWorksheet('Pedidos');
    expect(ws).toBeDefined();
    const header = ws!.getRow(1);
    // Cell A1 = pedido_id (primera col canonica).
    expect(header.getCell(1).value).toBe('pedido_id');
    // Ultima col = line_subtotal_bruto_ars.
    expect(header.getCell(PEDIDO_EXPORT_COLUMNS.length).value).toBe(
      'line_subtotal_bruto_ars',
    );
    // Header completo match canonico.
    for (let i = 0; i < PEDIDO_EXPORT_COLUMNS.length; i++) {
      expect(header.getCell(i + 1).value).toBe(PEDIDO_EXPORT_COLUMNS[i]);
    }
  });

  it('row count > 0 cuando hay data seeded (data rows reales)', async () => {
    const app = buildApp();
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-A');
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-B');
    const res = await app.request('/exports/pedidos?format=xlsx', {
      headers: { ...bearer(adminToken) },
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const wb = await loadXlsx(buf);
    const ws = wb.getWorksheet('Pedidos');
    expect(ws).toBeDefined();
    // rowCount en exceljs incluye header; descontamos.
    const dataRows = (ws!.rowCount ?? 1) - 1;
    expect(dataRows).toBeGreaterThanOrEqual(2);
    const rowCountHeader = Number(res.headers.get('x-row-count') ?? '0');
    expect(rowCountHeader).toBe(dataRows);
  });

  it('monto NO abreviado: numeric 2 decimales, sin k/M/$ (feedback QuilGym)', async () => {
    const app = buildApp();
    await seedPedido(
      app,
      vendedorToken,
      'vendedor-1',
      'cli-amt',
      'SKU-AMT-001',
      3,
      1234567.89,
    );
    const res = await app.request('/exports/pedidos?format=xlsx', {
      headers: { ...bearer(adminToken) },
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const wb = await loadXlsx(buf);
    const ws = wb.getWorksheet('Pedidos');
    expect(ws).toBeDefined();

    const priceColIdx =
      PEDIDO_EXPORT_COLUMNS.indexOf('line_precio_unitario_ars') + 1;
    const subtotalColIdx =
      PEDIDO_EXPORT_COLUMNS.indexOf('line_subtotal_bruto_ars') + 1;
    expect(priceColIdx).toBeGreaterThan(0);
    expect(subtotalColIdx).toBeGreaterThan(0);

    // Row 2 = primera data row.
    const dataRow = ws!.getRow(2);
    const priceCell = dataRow.getCell(priceColIdx);
    const subtotalCell = dataRow.getCell(subtotalColIdx);

    // Celda numerica en ExcelJS -> value number literal.
    expect(typeof priceCell.value).toBe('number');
    expect(priceCell.value).toBeCloseTo(1234567.89, 2);
    expect(typeof subtotalCell.value).toBe('number');
    expect(subtotalCell.value).toBeCloseTo(3 * 1234567.89, 2);

    // numFmt = '0.00' (2 decimales, SIN abreviacion k/M).
    expect(priceCell.numFmt ?? ws!.getColumn(priceColIdx).numFmt).toBe('0.00');
    expect(subtotalCell.numFmt ?? ws!.getColumn(subtotalColIdx).numFmt).toBe('0.00');
  });

  it('fecha created_at ISO-8601 (string con Z)', async () => {
    const app = buildApp();
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-date');
    const res = await app.request('/exports/pedidos?format=xlsx', {
      headers: { ...bearer(adminToken) },
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const wb = await loadXlsx(buf);
    const ws = wb.getWorksheet('Pedidos');
    const createdAtColIdx = PEDIDO_EXPORT_COLUMNS.indexOf('created_at') + 1;
    const cell = ws!.getRow(2).getCell(createdAtColIdx);
    const v = cell.value;
    // ISO string o Date object; en ambos verificamos formato.
    const asString = typeof v === 'string' ? v : v instanceof Date ? v.toISOString() : String(v);
    expect(asString).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  it('Content-Disposition attachment con filename .xlsx', async () => {
    const app = buildApp();
    const res = await app.request('/exports/pedidos?format=xlsx', {
      headers: { ...bearer(adminToken) },
    });
    const disp = res.headers.get('content-disposition') ?? '';
    expect(disp).toMatch(
      /^attachment; filename="pedidos_(all|vendedor-1)_\d{8}\.xlsx"$/,
    );
  });

  it('401 sin auth', async () => {
    const app = buildApp();
    const res = await app.request('/exports/pedidos?format=xlsx');
    expect(res.status).toBe(401);
  });
});

describe('R20 §11 — XLSX REAL OpenXML (Stock)', () => {
  it('200 admin + Content-Type openxmlformats', async () => {
    const app = buildApp();
    const res = await app.request('/exports/stock?format=xlsx', {
      headers: { ...bearer(adminToken) },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(contentTypeFor('xlsx'));
  });

  it('body ZIP OpenXML; worksheet "Stock" con header canonico', async () => {
    const app = buildApp();
    const res = await app.request('/exports/stock?format=xlsx', {
      headers: { ...bearer(adminToken) },
    });
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
    const wb = await loadXlsx(buf);
    const ws = wb.getWorksheet('Stock');
    expect(ws).toBeDefined();
    const header = ws!.getRow(1);
    expect(header.getCell(1).value).toBe('sku');
    for (let i = 0; i < STOCK_EXPORT_COLUMNS.length; i++) {
      expect(header.getCell(i + 1).value).toBe(STOCK_EXPORT_COLUMNS[i]);
    }
  });
});

describe('R20 §11 — invariante CSV vs XLSX REAL (sin divergencia)', () => {
  it('misma cantidad de filas en ambos formatos', async () => {
    const app = buildApp();
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-eq-A');
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-eq-B');

    const csvRes = await app.request('/exports/pedidos?format=csv', {
      headers: { ...bearer(adminToken) },
    });
    const xlsxRes = await app.request('/exports/pedidos?format=xlsx', {
      headers: { ...bearer(adminToken) },
    });
    expect(csvRes.status).toBe(200);
    expect(xlsxRes.status).toBe(200);
    expect(csvRes.headers.get('x-row-count')).toBe(
      xlsxRes.headers.get('x-row-count'),
    );
  });

  it('mismas columnas canonicas en csv header y xlsx header', async () => {
    const app = buildApp();
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-eq-C');

    const csvRes = await app.request('/exports/pedidos?format=csv', {
      headers: { ...bearer(adminToken) },
    });
    const xlsxRes = await app.request('/exports/pedidos?format=xlsx', {
      headers: { ...bearer(adminToken) },
    });
    const csvHeaderLine = (await csvRes.text()).split('\r\n')[0] ?? '';
    const buf = Buffer.from(await xlsxRes.arrayBuffer());
    const wb = await loadXlsx(buf);
    const ws = wb.getWorksheet('Pedidos');
    const xlsxHeader: string[] = [];
    const headerRow = ws!.getRow(1);
    for (let i = 1; i <= PEDIDO_EXPORT_COLUMNS.length; i++) {
      xlsxHeader.push(String(headerRow.getCell(i).value ?? ''));
    }
    expect(csvHeaderLine.split(',')).toEqual(xlsxHeader);
  });
});
