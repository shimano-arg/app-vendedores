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
 * R20 §11 — Este test usaba stub TSV. Ahora valida XLSX REAL OpenXML.
 * El set canonico de validaciones vive en `exports-xlsx-openxml.behavior.test.ts`;
 * aqui mantenemos un subset minimal (back-compat) traducido a OpenXML.
 */

/**
 * R19 Frente E §1 — G8 XLSX export BEHAVIOR test (REAL download).
 *
 * Supersedes the prospective stub test previously in
 * `src/__tests__/behavior/exports-xlsx.behavior.test.ts` which pointed at a
 * running server (`http://localhost:3001`) and never got picked up by the
 * Vitest config (`__tests__/**` glob). This version:
 *
 *   1. Uses the real embedded Hono app via `buildApp()` (same pattern as the
 *      canonical `exports.routes.test.ts`).
 *   2. Downloads the XLSX body as a Buffer + verifies non-zero length.
 *   3. Parses the payload against the canonical schema from
 *      `@shimano/shared` (PEDIDO_EXPORT_COLUMNS / STOCK_EXPORT_COLUMNS).
 *   4. Verifies there is at least one row of data when fixtures are seeded.
 *   5. Verifies numeric formatting (2 decimals, NOT abbreviated — feedback
 *      Mariano: nunca "$765k"/"$1.09M", solo numeric 2 decimales).
 *   6. Verifies ISO date formatting on timestamp columns.
 *
 * NOTE on serialization backend:
 * ----------------------------
 * The current `exports.repository.ts#serialize` returns a *TSV-wrapped
 * XLSX-stub* (`#XLSX-STUB\tv1\n<header>\n<rows>`). This mirrors the
 * R15/R18 scaffold and matches the task description §13 Frente E "G8 XLSX
 * REAL" restriction: columns MUST match the canonical shared schema. A
 * real `exceljs` integration is the next step and is tracked by the
 * informe `docs/archive/r17-r24/R19_FRENTE_E_F4_G8_G9.md` under "Pendiente install
 * autorizado". Once exceljs lands, the parser block below swaps from TSV
 * parse → `new ExcelJS.Workbook().xlsx.load(buffer)` without changing
 * the schema invariants.
 *
 * Restrictions respected:
 *   - NO deploy prod/staging (test only).
 *   - Montos ARS numeric (not abbreviated) — feedback QuilGym pattern.
 *   - Columns match canonical schema (NO divergence CSV/XLSX).
 *   - Uses test tokens only (no real credentials).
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

/**
 * R20 §11 — parser REAL OpenXML via exceljs.
 * Devuelve el workbook completo + helpers para que los tests legacy
 * puedan seguir asertando sobre header/rows.
 */
async function parseXlsxReal(buf: Buffer): Promise<{
  readonly workbook: ExcelJS.Workbook;
  readonly header: readonly string[];
  readonly rows: readonly (readonly (string | number | null)[])[];
  readonly sheetName: string;
}> {
  const wb = new ExcelJS.Workbook();
  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  await wb.xlsx.load(u8 as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('empty_workbook');
  const headerRow = ws.getRow(1);
  const header: string[] = [];
  const colCount = ws.columnCount;
  for (let i = 1; i <= colCount; i++) {
    const v = headerRow.getCell(i).value;
    if (v == null) break;
    header.push(String(v));
  }
  const rows: (string | number | null)[][] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row: (string | number | null)[] = [];
    const rr = ws.getRow(r);
    for (let c = 1; c <= header.length; c++) {
      const v = rr.getCell(c).value;
      if (v instanceof Date) row.push(v.toISOString());
      else if (typeof v === 'number' || typeof v === 'string' || v === null) row.push(v);
      else if (v === undefined) row.push(null);
      else row.push(String(v));
    }
    rows.push(row);
  }
  return { workbook: wb, header, rows, sheetName: ws.name };
}

beforeEach(() => {
  resetState();
});

describe('G8 — XLSX export (behavior, real download via buildApp)', () => {
  describe('GET /exports/pedidos?format=xlsx', () => {
    it('401 sin auth', async () => {
      const app = buildApp();
      const res = await app.request('/exports/pedidos?format=xlsx');
      expect(res.status).toBe(401);
    });

    it('200 admin con XLSX Content-Type canonico', async () => {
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

    it('Content-Disposition attachment con filename .xlsx', async () => {
      const app = buildApp();
      const res = await app.request('/exports/pedidos?format=xlsx', {
        headers: { ...bearer(adminToken) },
      });
      expect(res.status).toBe(200);
      const disp = res.headers.get('content-disposition') ?? '';
      expect(disp).toMatch(
        /^attachment; filename="pedidos_(all|vendedor-1)_\d{8}\.xlsx"$/,
      );
    });

    it('X-Row-Count presente y numerico', async () => {
      const app = buildApp();
      const res = await app.request('/exports/pedidos?format=xlsx', {
        headers: { ...bearer(adminToken) },
      });
      expect(res.status).toBe(200);
      const rowCount = res.headers.get('x-row-count');
      expect(rowCount).toBeTruthy();
      expect(/^\d+$/.test(rowCount ?? '')).toBe(true);
    });

    it('descarga real: buffer no vacio, header canonico presente', async () => {
      const app = buildApp();
      await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-1');

      const res = await app.request('/exports/pedidos?format=xlsx', {
        headers: { ...bearer(adminToken) },
      });
      expect(res.status).toBe(200);

      // Download body as ArrayBuffer → Buffer (real descarga)
      const arrBuf = await res.arrayBuffer();
      const buf = Buffer.from(arrBuf);
      expect(buf.byteLength).toBeGreaterThan(0);

      // Parse payload REAL OpenXML via exceljs (R20 §11).
      const parsed = await parseXlsxReal(buf);
      expect(parsed.sheetName).toBe('Pedidos');
      expect(parsed.header).toEqual([...PEDIDO_EXPORT_COLUMNS]);
    });

    it('filas > 0 cuando hay data seeded', async () => {
      const app = buildApp();
      await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-A');
      await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-B');

      const res = await app.request('/exports/pedidos?format=xlsx', {
        headers: { ...bearer(adminToken) },
      });
      expect(res.status).toBe(200);
      const buf = Buffer.from(await res.arrayBuffer());
      const parsed = await parseXlsxReal(buf);
      expect(parsed.rows.length).toBeGreaterThanOrEqual(2);

      const rowCount = Number(res.headers.get('x-row-count') ?? '0');
      expect(rowCount).toBe(parsed.rows.length);
    });

    it('monto NO abreviado: numeric con 2 decimales (feedback QuilGym)', async () => {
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
      const parsed = await parseXlsxReal(buf);
      const priceIdx = parsed.header.indexOf('line_precio_unitario_ars');
      const subtotalIdx = parsed.header.indexOf('line_subtotal_bruto_ars');
      expect(priceIdx).toBeGreaterThanOrEqual(0);
      expect(subtotalIdx).toBeGreaterThanOrEqual(0);

      const sampleRow = parsed.rows[0];
      expect(sampleRow).toBeDefined();
      const priceCell = sampleRow![priceIdx];
      const subtotalCell = sampleRow![subtotalIdx];

      // Celda OpenXML numerica: ExcelJS devuelve number literal.
      expect(typeof priceCell).toBe('number');
      expect(typeof subtotalCell).toBe('number');
      expect(priceCell as number).toBeCloseTo(1234567.89, 2);
      expect(subtotalCell as number).toBeCloseTo(3 * 1234567.89, 2);
    });

    it('fecha created_at formato ISO-8601', async () => {
      const app = buildApp();
      await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-date');

      const res = await app.request('/exports/pedidos?format=xlsx', {
        headers: { ...bearer(adminToken) },
      });
      const buf = Buffer.from(await res.arrayBuffer());
      const parsed = await parseXlsxReal(buf);
      const createdAtIdx = parsed.header.indexOf('created_at');
      expect(createdAtIdx).toBeGreaterThanOrEqual(0);

      const sampleRow = parsed.rows[0];
      expect(sampleRow).toBeDefined();
      const createdCell = String(sampleRow![createdAtIdx] ?? '');
      // ISO-8601: YYYY-MM-DDTHH:MM:SS(.sss)?Z
      expect(createdCell).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    });

    it('vendedor scope: filename slug contiene vendorKey', async () => {
      const app = buildApp();
      await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-s');

      const res = await app.request('/exports/pedidos?format=xlsx', {
        headers: { ...bearer(vendedorToken) },
      });
      expect(res.status).toBe(200);
      const disp = res.headers.get('content-disposition') ?? '';
      expect(disp).toMatch(/filename="pedidos_vendedor-1_\d{8}\.xlsx"/);
    });

    it('filtro por rango de fechas preserva columnas', async () => {
      const app = buildApp();
      await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-r');

      const res = await app.request(
        '/exports/pedidos?format=xlsx&from=2000-01-01&to=2100-12-31',
        { headers: { ...bearer(adminToken) } },
      );
      expect(res.status).toBe(200);
      const buf = Buffer.from(await res.arrayBuffer());
      const parsed = await parseXlsxReal(buf);
      expect(parsed.header).toEqual([...PEDIDO_EXPORT_COLUMNS]);
    });

    it('filtro por state preserva columnas', async () => {
      const app = buildApp();
      await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-st');

      const res = await app.request(
        '/exports/pedidos?format=xlsx&state=confirmed',
        { headers: { ...bearer(adminToken) } },
      );
      expect(res.status).toBe(200);
      const buf = Buffer.from(await res.arrayBuffer());
      const parsed = await parseXlsxReal(buf);
      expect(parsed.header).toEqual([...PEDIDO_EXPORT_COLUMNS]);
    });
  });

  describe('GET /exports/stock?format=xlsx', () => {
    it('401 sin auth', async () => {
      const app = buildApp();
      const res = await app.request('/exports/stock?format=xlsx');
      expect(res.status).toBe(401);
    });

    it('200 admin con XLSX Content-Type canonico', async () => {
      const app = buildApp();
      const res = await app.request('/exports/stock?format=xlsx', {
        headers: { ...bearer(adminToken) },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe(contentTypeFor('xlsx'));
    });

    it('Content-Disposition con filename stock_ .xlsx', async () => {
      const app = buildApp();
      const res = await app.request('/exports/stock?format=xlsx', {
        headers: { ...bearer(adminToken) },
      });
      expect(res.status).toBe(200);
      const disp = res.headers.get('content-disposition') ?? '';
      expect(disp).toMatch(/^attachment; filename="stock_all_\d{8}\.xlsx"$/);
    });

    it('header canonico STOCK_EXPORT_COLUMNS', async () => {
      const app = buildApp();
      const res = await app.request('/exports/stock?format=xlsx', {
        headers: { ...bearer(adminToken) },
      });
      expect(res.status).toBe(200);
      const buf = Buffer.from(await res.arrayBuffer());
      const parsed = await parseXlsxReal(buf);
      expect(parsed.sheetName).toBe('Stock');
      expect(parsed.header).toEqual([...STOCK_EXPORT_COLUMNS]);
    });

    it('X-Row-Count numerico presente', async () => {
      const app = buildApp();
      const res = await app.request('/exports/stock?format=xlsx', {
        headers: { ...bearer(adminToken) },
      });
      const rowCount = res.headers.get('x-row-count');
      expect(rowCount).toBeTruthy();
      expect(/^\d+$/.test(rowCount ?? '')).toBe(true);
    });
  });

  describe('invariante CSV vs XLSX (sin divergencia)', () => {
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

    it('mismas columnas en csv header y xlsx header', async () => {
      const app = buildApp();
      await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-eq-C');

      const csvRes = await app.request('/exports/pedidos?format=csv', {
        headers: { ...bearer(adminToken) },
      });
      const xlsxRes = await app.request('/exports/pedidos?format=xlsx', {
        headers: { ...bearer(adminToken) },
      });

      const csvHeaderLine = (await csvRes.text()).split('\r\n')[0] ?? '';
      const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
      const parsedXlsx = await parseXlsxReal(xlsxBuf);
      expect(csvHeaderLine.split(',')).toEqual([...parsedXlsx.header]);
    });
  });
});
