import { describe, it, expect, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { _repos } from '../src/routes/transaccional.js';
import { mintToken, bearer } from './_helpers/jwt.js';
import { reqJson } from './_helpers/request.js';

/**
 * Tests de integración end-to-end sobre las rutas /tx/*.
 *
 * Usa el modo fixture (sin DB). Validan el flow completo: auth + validación +
 * repo + response shape.
 */

interface PedidoResp {
  id: string;
  state: string;
  vendedorId: string;
  orderNumber: number | null;
  source: string;
  lineas: Array<{ id: string; cantidad: number; estado: string }>;
}

interface AsigResp {
  id: string;
  qtyAsignada: number;
}

interface WaitlistResp {
  id: string;
}

interface MaterializeResp {
  pedido: PedidoResp;
  waitlistId: string;
}

interface RepartoResp {
  id: string;
  ruta: string;
  state: string;
}

interface RepartoItemResp {
  id: string;
  qtyAEntregar: number;
}

interface StockResp {
  sku: string;
  libre: number;
}

interface ListResp<T> {
  data: readonly T[];
  total: number;
}

function resetState() {
  _repos.stockRepo._fixtureReset();
  _repos.pedidosTxRepo._fixtureReset();
  _repos.asigRepo._fixtureReset();
  _repos.backorderRepo._fixtureReset();
  _repos.waitlistRepo._fixtureReset();
  _repos.repartoRepo._fixtureReset();
}

const vendedorToken = mintToken({
  role: 'vendedor',
  vendorKey: 'vendedor-1',
  sub: 'vendedor-1-user',
});
const vendedor2Token = mintToken({
  role: 'vendedor',
  vendorKey: 'vendedor-2',
  sub: 'vendedor-2-user',
});
const adminToken = mintToken({
  role: 'admin',
  vendorKey: null,
  sub: 'admin-1',
});

const jsonHdr = { 'Content-Type': 'application/json' };

beforeEach(() => {
  resetState();
});

describe('POST /tx/pedidos', () => {
  it('201 creando pedido como vendedor', async () => {
    const app = buildApp();
    const { status, body } = await reqJson<PedidoResp>(app, '/tx/pedidos', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
      }),
    });
    expect(status).toBe(201);
    expect(body.id).toBeTruthy();
    expect(body.state).toBe('pending');
    expect(body.lineas).toHaveLength(1);
  });

  it('401 sin token', async () => {
    const app = buildApp();
    const { status } = await reqJson(app, '/tx/pedidos', {
      method: 'POST',
      headers: jsonHdr,
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
      }),
    });
    expect(status).toBe(401);
  });

  it('403 vendedor crea pedido con vendedorId de otro vendedor', async () => {
    const app = buildApp();
    const { status } = await reqJson(app, '/tx/pedidos', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-2',
        clienteId: 'cliente-b',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
      }),
    });
    expect(status).toBe(403);
  });

  it('400 con body inválido (sin lineas)', async () => {
    const app = buildApp();
    const { status } = await reqJson(app, '/tx/pedidos', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [],
      }),
    });
    expect(status).toBe(400);
  });

  it('idempotencia: 2 POSTs con mismo syncBatchId retornan mismo id', async () => {
    const app = buildApp();
    const batchId = `batch-${Date.now()}`;
    const { body: b1 } = await reqJson<PedidoResp>(app, '/tx/pedidos', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 1 }],
        syncBatchId: batchId,
      }),
    });
    const { body: b2 } = await reqJson<PedidoResp>(app, '/tx/pedidos', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 999, precioUnitario: 1 }],
        syncBatchId: batchId,
      }),
    });
    expect(b2.id).toBe(b1.id);
  });
});

async function createPedido(
  // biome-ignore lint/suspicious/noExplicitAny: Hono app
  app: any,
  token: string,
  vendedorId: string,
  sku = 'SKU-DEMO-001',
  cantidad = 5,
): Promise<PedidoResp> {
  const { body } = await reqJson<PedidoResp>(app, '/tx/pedidos', {
    method: 'POST',
    headers: { ...jsonHdr, ...bearer(token) },
    body: JSON.stringify({
      vendedorId,
      clienteId: 'cliente-a',
      lineas: [{ sku, cantidad, precioUnitario: 100 }],
    }),
  });
  return body;
}

describe('POST /tx/pedidos/:id/confirm', () => {
  it('confirma pedido exitosamente', async () => {
    const app = buildApp();
    const created = await createPedido(app, vendedorToken, 'vendedor-1');
    const { status, body } = await reqJson<PedidoResp>(app, `/tx/pedidos/${created.id}/confirm`, {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({}),
    });
    expect(status).toBe(200);
    expect(body.state).toBe('confirmed');
    expect(body.orderNumber).toBeTypeOf('number');
  });

  it('403 vendedor-2 confirma pedido de vendedor-1', async () => {
    const app = buildApp();
    const created = await createPedido(app, vendedorToken, 'vendedor-1', 'SKU-DEMO-001', 1);
    const { status } = await reqJson(app, `/tx/pedidos/${created.id}/confirm`, {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedor2Token) },
      body: JSON.stringify({}),
    });
    expect(status).toBe(403);
  });

  it('admin confirma pedido de otro vendedor', async () => {
    const app = buildApp();
    const created = await createPedido(app, vendedorToken, 'vendedor-1', 'SKU-DEMO-001', 3);
    const { status } = await reqJson(app, `/tx/pedidos/${created.id}/confirm`, {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(adminToken) },
      body: JSON.stringify({}),
    });
    expect(status).toBe(200);
  });

  it('404 pedido inexistente', async () => {
    const app = buildApp();
    const { status } = await reqJson(app, '/tx/pedidos/does-not-exist/confirm', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({}),
    });
    expect(status).toBe(404);
  });
});

describe('DELETE /tx/pedidos/:id (cancel)', () => {
  it('cancela y libera reservas', async () => {
    const app = buildApp();
    const created = await createPedido(app, vendedorToken, 'vendedor-1', 'SKU-DEMO-001', 5);
    await reqJson(app, `/tx/pedidos/${created.id}/confirm`, {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({}),
    });
    const { status, body } = await reqJson<PedidoResp>(app, `/tx/pedidos/${created.id}`, {
      method: 'DELETE',
      headers: bearer(vendedorToken),
    });
    expect(status).toBe(200);
    expect(body.state).toBe('cancelled');
  });
});

describe('GET /tx/pedidos', () => {
  it('vendedor ve solo sus pedidos', async () => {
    const app = buildApp();
    await createPedido(app, vendedorToken, 'vendedor-1');
    await createPedido(app, vendedor2Token, 'vendedor-2');
    const { body } = await reqJson<ListResp<PedidoResp>>(app, '/tx/pedidos', {
      headers: bearer(vendedorToken),
    });
    expect(body.data.every((p) => p.vendedorId === 'vendedor-1')).toBe(true);
  });

  it('admin ve todos', async () => {
    const app = buildApp();
    await createPedido(app, vendedorToken, 'vendedor-1');
    await createPedido(app, vendedor2Token, 'vendedor-2');
    const { body } = await reqJson<ListResp<PedidoResp>>(app, '/tx/pedidos', {
      headers: bearer(adminToken),
    });
    expect(body.total).toBeGreaterThanOrEqual(2);
  });
});

describe('POST /tx/asig/assign', () => {
  it('admin asigna stock a línea de pedido', async () => {
    const app = buildApp();
    const pedido = await createPedido(app, vendedorToken, 'vendedor-1', 'SKU-DEMO-001', 5);
    const { status, body } = await reqJson<AsigResp>(app, '/tx/asig/assign', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(adminToken) },
      body: JSON.stringify({
        pedidoId: pedido.id,
        pedidoLineaId: pedido.lineas[0]!.id,
        sku: 'SKU-DEMO-001',
        qty: 5,
      }),
    });
    expect(status).toBe(201);
    expect(body.qtyAsignada).toBe(5);
  });

  it('403 vendedor intenta asignar', async () => {
    const app = buildApp();
    const { status } = await reqJson(app, '/tx/asig/assign', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({
        pedidoId: 'x',
        pedidoLineaId: 'y',
        sku: 'SKU-DEMO-001',
        qty: 1,
      }),
    });
    expect(status).toBe(403);
  });

  it('409 con qty > stock libre', async () => {
    const app = buildApp();
    const pedido = await createPedido(app, vendedorToken, 'vendedor-1', 'SKU-DEMO-005', 50);
    const { status } = await reqJson(app, '/tx/asig/assign', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(adminToken) },
      body: JSON.stringify({
        pedidoId: pedido.id,
        pedidoLineaId: pedido.lineas[0]!.id,
        sku: 'SKU-DEMO-005',
        qty: 50,
      }),
    });
    expect(status).toBe(409);
  });
});

describe('POST /tx/waitlists + materialize', () => {
  it('crea waitlist y materializa en pedido', async () => {
    const app = buildApp();
    const { body: w } = await reqJson<WaitlistResp>(app, '/tx/waitlists', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        items: [{ sku: 'SKU-DEMO-001', cantidad: 3, precioUnitario: 100 }],
      }),
    });
    expect(w.id).toBeTruthy();
    const { status, body } = await reqJson<MaterializeResp>(app, '/tx/waitlists/materialize', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({ waitlistId: w.id }),
    });
    expect(status).toBe(201);
    expect(body.pedido.id).toBeTruthy();
    expect(body.pedido.source).toBe('waitlist');
  });

  it('409 materialize dos veces el mismo waitlist', async () => {
    const app = buildApp();
    const { body: w } = await reqJson<WaitlistResp>(app, '/tx/waitlists', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        items: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 1 }],
      }),
    });
    await reqJson(app, '/tx/waitlists/materialize', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({ waitlistId: w.id }),
    });
    const { status } = await reqJson(app, '/tx/waitlists/materialize', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({ waitlistId: w.id }),
    });
    expect(status).toBe(409);
  });
});

describe('POST /tx/repartos (admin-only)', () => {
  it('crea reparto, añade item y marca entregado', async () => {
    const app = buildApp();
    const pedido = await createPedido(app, vendedorToken, 'vendedor-1', 'SKU-DEMO-001', 5);
    const { body: asig } = await reqJson<AsigResp>(app, '/tx/asig/assign', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(adminToken) },
      body: JSON.stringify({
        pedidoId: pedido.id,
        pedidoLineaId: pedido.lineas[0]!.id,
        sku: 'SKU-DEMO-001',
        qty: 5,
      }),
    });
    const { body: reparto } = await reqJson<RepartoResp>(app, '/tx/repartos', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(adminToken) },
      body: JSON.stringify({ ruta: 'CABA-01', fechaSalida: '2026-11-30' }),
    });
    const { body: item } = await reqJson<RepartoItemResp>(app, '/tx/repartos/items', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(adminToken) },
      body: JSON.stringify({ repartoId: reparto.id, stockAsignadoId: asig.id, qtyAEntregar: 5 }),
    });
    const { status } = await reqJson(app, '/tx/repartos/items/mark-delivered', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(adminToken) },
      body: JSON.stringify({ repartoItemId: item.id, qtyEntregada: 5 }),
    });
    expect(status).toBe(200);
  });

  it('403 vendedor crea reparto', async () => {
    const app = buildApp();
    const { status } = await reqJson(app, '/tx/repartos', {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({ ruta: 'X', fechaSalida: '2026-11-30' }),
    });
    expect(status).toBe(403);
  });
});

describe('GET /tx/stock/:sku', () => {
  it('200 con niveles existentes', async () => {
    const app = buildApp();
    const { status, body } = await reqJson<StockResp>(app, '/tx/stock/SKU-DEMO-001', {
      headers: bearer(vendedorToken),
    });
    expect(status).toBe(200);
    expect(body.libre).toBeTypeOf('number');
  });

  it('404 sin snapshot', async () => {
    const app = buildApp();
    const { status } = await reqJson(app, '/tx/stock/SKU-UNKNOWN', {
      headers: bearer(vendedorToken),
    });
    expect(status).toBe(404);
  });
});

describe('GET /tx/backorder/pedido/:pedidoId', () => {
  it('lista BOs del pedido post-confirm sin stock', async () => {
    const app = buildApp();
    const pedido = await createPedido(app, vendedorToken, 'vendedor-1', 'SKU-DEMO-003', 5);
    await reqJson(app, `/tx/pedidos/${pedido.id}/confirm`, {
      method: 'POST',
      headers: { ...jsonHdr, ...bearer(vendedorToken) },
      body: JSON.stringify({}),
    });
    const { status, body } = await reqJson<ListResp<unknown>>(
      app,
      `/tx/backorder/pedido/${pedido.id}`,
      { headers: bearer(vendedorToken) },
    );
    expect(status).toBe(200);
    expect(body.total).toBeGreaterThan(0);
  });
});
