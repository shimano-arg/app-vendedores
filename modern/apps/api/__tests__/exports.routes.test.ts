import { describe, it, expect, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { _repos as _txRepos } from '../src/routes/transaccional.js';
import { mintToken, bearer } from './_helpers/jwt.js';
import { PEDIDO_EXPORT_COLUMNS, STOCK_EXPORT_COLUMNS } from '@shimano/shared';

/**
 * R15 §9 — Tests integración rutas /exports.
 *
 * Verifica:
 *   - Auth / scope por rol.
 *   - Content-Type correcto.
 *   - Content-Disposition con filename.
 *   - X-Row-Count + X-Byte-Length headers.
 *   - Body CSV con header + CRLF.
 */

function resetState() {
  _txRepos.stockRepo._fixtureReset();
  _txRepos.backorderRepo._fixtureReset();
  _txRepos.pedidosTxRepo._fixtureReset();
  _txRepos.asigRepo._fixtureReset();
  _txRepos.waitlistRepo._fixtureReset();
  _txRepos.repartoRepo._fixtureReset();
}

const vendedorToken = mintToken({ role: 'vendedor', vendorKey: 'vendedor-1', sub: 'v1-user' });
const vendedor2Token = mintToken({ role: 'vendedor', vendorKey: 'vendedor-2', sub: 'v2-user' });
const adminToken = mintToken({ role: 'admin', vendorKey: null, sub: 'admin-1' });

async function seedPedido(
  app: ReturnType<typeof buildApp>,
  token: string,
  vendedorId: string,
  clienteId: string,
  sku = 'SKU-DEMO-001',
  cantidad = 1,
  precio = 100,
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
  const body = (await res.json()) as { id: string };
  return body.id;
}

beforeEach(() => {
  resetState();
});

describe('GET /exports/pedidos (auth)', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/exports/pedidos');
    expect(res.status).toBe(401);
  });

  it('200 admin con CSV header', async () => {
    const app = buildApp();
    const res = await app.request('/exports/pedidos', {
      headers: { ...bearer(adminToken) },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    const body = await res.text();
    const headerLine = body.split('\r\n')[0];
    expect(headerLine).toBe(PEDIDO_EXPORT_COLUMNS.join(','));
  });

  it('Content-Disposition con filename canónico', async () => {
    const app = buildApp();
    const res = await app.request('/exports/pedidos', {
      headers: { ...bearer(adminToken) },
    });
    expect(res.status).toBe(200);
    const disp = res.headers.get('content-disposition') ?? '';
    expect(disp).toMatch(/attachment; filename="pedidos_(all|vendedor-1)_\d{8}\.csv"/);
  });

  it('X-Row-Count y X-Byte-Length headers consistentes', async () => {
    const app = buildApp();
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-1');
    const res = await app.request('/exports/pedidos', {
      headers: { ...bearer(adminToken) },
    });
    const rowCount = Number(res.headers.get('x-row-count'));
    const byteLength = Number(res.headers.get('x-byte-length'));
    const body = await res.text();
    expect(rowCount).toBe(1);
    expect(byteLength).toBe(Buffer.byteLength(body, 'utf8'));
  });
});

describe('GET /exports/pedidos (scope por rol)', () => {
  it('vendedor solo ve sus propios pedidos', async () => {
    const app = buildApp();
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-1');
    await seedPedido(app, vendedor2Token, 'vendedor-2', 'cli-2');
    const res = await app.request('/exports/pedidos', {
      headers: { ...bearer(vendedorToken) },
    });
    const body = await res.text();
    const lines = body.split('\r\n').filter((l) => l.length);
    // 1 header + 1 data = 2 lines.
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('vendedor-1');
    expect(lines[1]).not.toContain('vendedor-2');
  });

  it('non-admin pidiendo otro vendedor → 0 filas (denied silencioso)', async () => {
    const app = buildApp();
    await seedPedido(app, vendedor2Token, 'vendedor-2', 'cli-2');
    const res = await app.request('/exports/pedidos?vendedor=vendedor-2', {
      headers: { ...bearer(vendedorToken) },
    });
    const body = await res.text();
    const lines = body.split('\r\n').filter((l) => l.length);
    expect(lines).toHaveLength(1); // solo header
    expect(Number(res.headers.get('x-row-count'))).toBe(0);
  });

  it('admin con vendedor=X filtra correctamente', async () => {
    const app = buildApp();
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-1');
    await seedPedido(app, vendedor2Token, 'vendedor-2', 'cli-2');
    const res = await app.request('/exports/pedidos?vendedor=vendedor-1', {
      headers: { ...bearer(adminToken) },
    });
    expect(Number(res.headers.get('x-row-count'))).toBe(1);
  });
});

describe('GET /exports/pedidos (formato XLSX OpenXML real, R20 §G8)', () => {
  it('Content-Type XLSX + body ZIP OOXML (magic PK\\x03\\x04)', async () => {
    const app = buildApp();
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-1');
    const res = await app.request('/exports/pedidos?format=xlsx', {
      headers: { ...bearer(adminToken) },
    });
    expect(res.headers.get('content-type')).toContain('spreadsheetml');
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.byteLength).toBeGreaterThan(0);
    // ZIP magic bytes
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
    expect(buf[2]).toBe(0x03);
    expect(buf[3]).toBe(0x04);
    expect(res.headers.get('content-disposition')).toMatch(/\.xlsx"/);
  });
});

describe('GET /exports/pedidos (BOM opcional)', () => {
  it('withBom=true → body arranca con BOM UTF-8 (0xEF 0xBB 0xBF)', async () => {
    const app = buildApp();
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-1');
    const res = await app.request('/exports/pedidos?withBom=true', {
      headers: { ...bearer(adminToken) },
    });
    // WHATWG Response.text() strips BOM; usar arrayBuffer para ver bytes crudos.
    const buf = new Uint8Array(await res.arrayBuffer());
    expect(buf[0]).toBe(0xef);
    expect(buf[1]).toBe(0xbb);
    expect(buf[2]).toBe(0xbf);
  });

  it('withBom=false (default) → body arranca sin BOM', async () => {
    const app = buildApp();
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-1');
    const res = await app.request('/exports/pedidos', {
      headers: { ...bearer(adminToken) },
    });
    const buf = new Uint8Array(await res.arrayBuffer());
    // Primer byte es 'p' de 'pedido_id'.
    expect(buf[0]).toBe('p'.charCodeAt(0));
  });
});

describe('GET /exports/pedidos (filtros)', () => {
  it('state=confirmed excluye pending', async () => {
    const app = buildApp();
    const p1Id = await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-1');
    await app.request(`/tx/pedidos/${p1Id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({}),
    });
    await seedPedido(app, vendedorToken, 'vendedor-1', 'cli-2', 'SKU-DEMO-002');
    const res = await app.request('/exports/pedidos?state=confirmed', {
      headers: { ...bearer(vendedorToken) },
    });
    expect(Number(res.headers.get('x-row-count'))).toBe(1);
  });

  it('from inválido → 400', async () => {
    const app = buildApp();
    const res = await app.request('/exports/pedidos?from=11-30-2026', {
      headers: { ...bearer(adminToken) },
    });
    expect(res.status).toBe(400);
  });
});

describe('GET /exports/stock', () => {
  it('200 header CSV con columnas de stock', async () => {
    const app = buildApp();
    const res = await app.request('/exports/stock', {
      headers: { ...bearer(adminToken) },
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    const header = body.split('\r\n')[0];
    expect(header).toBe(STOCK_EXPORT_COLUMNS.join(','));
  });

  it('deposito=11 trae fixtures seed', async () => {
    const app = buildApp();
    const res = await app.request('/exports/stock?deposito=11', {
      headers: { ...bearer(adminToken) },
    });
    const rc = Number(res.headers.get('x-row-count'));
    expect(rc).toBeGreaterThan(0);
  });

  it('deposito=12 vacío (0 filas en fixtures)', async () => {
    const app = buildApp();
    const res = await app.request('/exports/stock?deposito=12', {
      headers: { ...bearer(adminToken) },
    });
    expect(Number(res.headers.get('x-row-count'))).toBe(0);
  });

  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/exports/stock');
    expect(res.status).toBe(401);
  });

  it('body bytes = sum de líneas + CRLF (header-only con fixtures vacíos)', async () => {
    const app = buildApp();
    const res = await app.request('/exports/stock?deposito=99', {
      headers: { ...bearer(adminToken) },
    });
    const body = await res.text();
    const expected = STOCK_EXPORT_COLUMNS.join(',') + '\r\n';
    expect(body).toBe(expected);
    expect(Number(res.headers.get('x-byte-length'))).toBe(Buffer.byteLength(expected, 'utf8'));
  });
});
