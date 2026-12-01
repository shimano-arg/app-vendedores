import { describe, it, expect, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { _repos as _txRepos } from '../src/routes/transaccional.js';
import { mintToken, bearer } from './_helpers/jwt.js';
import { reqJson } from './_helpers/request.js';

/**
 * R15 §9 — Tests integración rutas /planner.
 *
 * Shape del board:
 *   { columns: { lista_espera: [], oferta: [], ... }, total, countByColumn, asOf }
 */

interface PlannerBoardResp {
  columns: Record<string, Array<{ pedidoId: string; column: string; vendedorId: string }>>;
  total: number;
  countByColumn: Record<string, number>;
  asOf: string;
}

interface PlannerListResp {
  data: Array<{ pedidoId: string; vendedorId: string; column: string; state: string }>;
  total: number;
}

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

beforeEach(() => {
  resetState();
});

describe('GET /planner (auth)', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const { status } = await reqJson(app, '/planner');
    expect(status).toBe(401);
  });

  it('200 vendedor con token', async () => {
    const app = buildApp();
    const { status, body } = await reqJson<PlannerBoardResp>(app, '/planner', {
      headers: { ...bearer(vendedorToken) },
    });
    expect(status).toBe(200);
    expect(body.total).toBe(0);
    expect(body.countByColumn.lista_espera).toBe(0);
  });
});

describe('GET /planner (board shape + scope)', () => {
  it('admin ve pedidos de todos los vendedores', async () => {
    const app = buildApp();
    // vendedor-1 crea 1 pedido.
    await reqJson(app, '/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cli-1',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
      }),
    });
    // vendedor-2 crea 1 pedido.
    await reqJson(app, '/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedor2Token) },
      body: JSON.stringify({
        vendedorId: 'vendedor-2',
        clienteId: 'cli-2',
        lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 100 }],
      }),
    });
    const { status, body } = await reqJson<PlannerBoardResp>(app, '/planner', {
      headers: { ...bearer(adminToken) },
    });
    expect(status).toBe(200);
    expect(body.total).toBe(2);
    expect(body.columns.lista_espera?.length).toBe(2);
  });

  it('vendedor solo ve los suyos', async () => {
    const app = buildApp();
    await reqJson(app, '/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cli-1',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
      }),
    });
    await reqJson(app, '/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedor2Token) },
      body: JSON.stringify({
        vendedorId: 'vendedor-2',
        clienteId: 'cli-2',
        lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 100 }],
      }),
    });
    const { body } = await reqJson<PlannerBoardResp>(app, '/planner', {
      headers: { ...bearer(vendedorToken) },
    });
    expect(body.total).toBe(1);
    expect(body.columns.lista_espera?.[0]?.vendedorId).toBe('vendedor-1');
  });

  it('non-admin pidiendo otro vendedor → total=0 (denied silencioso)', async () => {
    const app = buildApp();
    await reqJson(app, '/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedor2Token) },
      body: JSON.stringify({
        vendedorId: 'vendedor-2',
        clienteId: 'cli-2',
        lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 100 }],
      }),
    });
    const { body } = await reqJson<PlannerBoardResp>(app, '/planner?vendedor=vendedor-2', {
      headers: { ...bearer(vendedorToken) },
    });
    expect(body.total).toBe(0);
  });

  it('filtro column=oferta solo retorna confirmados', async () => {
    const app = buildApp();
    const { body: p1 } = await reqJson<{ id: string }>(app, '/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cli-1',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
      }),
    });
    await reqJson(app, `/tx/pedidos/${p1.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({}),
    });
    await reqJson(app, '/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cli-2',
        lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 100 }],
      }),
    });
    const { body } = await reqJson<PlannerBoardResp>(app, '/planner?column=oferta', {
      headers: { ...bearer(vendedorToken) },
    });
    expect(body.total).toBe(1);
    expect(body.columns.oferta?.[0]?.column).toBe('oferta');
  });

  it('asOf es timestamp ISO 8601', async () => {
    const app = buildApp();
    const { body } = await reqJson<PlannerBoardResp>(app, '/planner', {
      headers: { ...bearer(adminToken) },
    });
    expect(body.asOf).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  it('400 con query from inválido', async () => {
    const app = buildApp();
    const { status } = await reqJson(app, '/planner?from=11/30/2026', {
      headers: { ...bearer(adminToken) },
    });
    expect(status).toBe(400);
  });
});

describe('GET /planner/list', () => {
  it('retorna data array + total', async () => {
    const app = buildApp();
    await reqJson(app, '/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cli-1',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
      }),
    });
    const { status, body } = await reqJson<PlannerListResp>(app, '/planner/list', {
      headers: { ...bearer(adminToken) },
    });
    expect(status).toBe(200);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.total).toBe(body.data.length);
    expect(body.total).toBe(1);
  });
});
