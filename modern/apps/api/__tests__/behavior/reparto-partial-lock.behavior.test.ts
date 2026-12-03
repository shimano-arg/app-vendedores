import { describe, it, expect, beforeEach } from 'vitest';
import { buildApp } from '../../src/app.js';
import { _repos } from '../../src/routes/transaccional.js';
import { mintToken, bearer } from '../_helpers/jwt.js';
import { reqJson } from '../_helpers/request.js';

/**
 * R24 P11.C (D3): El flag `REPARTO_PARCIAL_ENABLED` arranca en `false` por
 * default (ver env.ts). Con el flag off el backend DEBE rechazar cualquier
 * transición con `0 < qtyEntregada < qtyAEntregar` y DEBE aceptar únicamente:
 *   - `qtyEntregada === qtyAEntregar` (all)         → 200
 *   - `qtyEntregada === 0`              (nothing)   → 200, item pendiente
 *
 * El bloqueo es fail-closed y no depende de la UI: cualquier header de bypass
 * sigue siendo rechazado. Los datos de prueba (SKU/vendedor/cliente) son
 * sinteticos; no se usan nombres reales.
 */

interface PedidoResp {
  readonly id: string;
  readonly lineas: ReadonlyArray<{ readonly id: string }>;
}

interface AsigResp {
  readonly id: string;
}

interface RepartoResp {
  readonly id: string;
}

interface RepartoItemResp {
  readonly id: string;
  readonly qtyAEntregar: number;
  readonly qtyEntregada: number;
  readonly entregadoAt: string | null;
}

interface ErrorResp {
  readonly error: string;
  readonly code: string;
}

const adminToken = mintToken({ role: 'admin', vendorKey: null, sub: 'admin-fake' });
const vendedorToken = mintToken({
  role: 'vendedor',
  vendorKey: 'vendedor-synth',
  sub: 'vendedor-synth-user',
});
const jsonHdr = { 'Content-Type': 'application/json' };

function resetState(): void {
  _repos.stockRepo._fixtureReset();
  _repos.pedidosTxRepo._fixtureReset();
  _repos.asigRepo._fixtureReset();
  _repos.backorderRepo._fixtureReset();
  _repos.waitlistRepo._fixtureReset();
  _repos.repartoRepo._fixtureReset();
}

// biome-ignore lint/suspicious/noExplicitAny: Hono app factory
async function seedItem(app: any, qtyAEntregar = 5): Promise<RepartoItemResp> {
  const { body: pedido } = await reqJson<PedidoResp>(app, '/tx/pedidos', {
    method: 'POST',
    headers: { ...jsonHdr, ...bearer(vendedorToken) },
    body: JSON.stringify({
      vendedorId: 'vendedor-synth',
      clienteId: 'cliente-synth',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: qtyAEntregar, precioUnitario: 100 }],
    }),
  });
  const { body: asig } = await reqJson<AsigResp>(app, '/tx/asig/assign', {
    method: 'POST',
    headers: { ...jsonHdr, ...bearer(adminToken) },
    body: JSON.stringify({
      pedidoId: pedido.id,
      pedidoLineaId: pedido.lineas[0]!.id,
      sku: 'SKU-DEMO-001',
      qty: qtyAEntregar,
    }),
  });
  const { body: reparto } = await reqJson<RepartoResp>(app, '/tx/repartos', {
    method: 'POST',
    headers: { ...jsonHdr, ...bearer(adminToken) },
    body: JSON.stringify({ ruta: 'RUTA-SYNTH', fechaSalida: '2026-11-30' }),
  });
  const { body: item } = await reqJson<RepartoItemResp>(app, '/tx/repartos/items', {
    method: 'POST',
    headers: { ...jsonHdr, ...bearer(adminToken) },
    body: JSON.stringify({
      repartoId: reparto.id,
      stockAsignadoId: asig.id,
      qtyAEntregar,
    }),
  });
  return item;
}

describe('R24 P11.C — reparto partial delivery feature gate (off=default)', () => {
  beforeEach(() => {
    resetState();
  });

  it('400 partial_delivery_disabled cuando qtyEntregada=3 de qtyAEntregar=5', async () => {
    const app = buildApp();
    const item = await seedItem(app, 5);
    const { status, body } = await reqJson<ErrorResp>(
      app,
      '/tx/repartos/items/mark-delivered',
      {
        method: 'POST',
        headers: { ...jsonHdr, ...bearer(adminToken) },
        body: JSON.stringify({ repartoItemId: item.id, qtyEntregada: 3 }),
      },
    );
    expect(status).toBe(400);
    expect(body.error).toBe('partial_delivery_disabled');
    expect(body.code).toBe('reparto_partial_disabled');
  });

  it('200 all: qtyEntregada=qtyAEntregar completa la entrega', async () => {
    const app = buildApp();
    const item = await seedItem(app, 5);
    const { status, body } = await reqJson<RepartoItemResp>(
      app,
      '/tx/repartos/items/mark-delivered',
      {
        method: 'POST',
        headers: { ...jsonHdr, ...bearer(adminToken) },
        body: JSON.stringify({ repartoItemId: item.id, qtyEntregada: 5 }),
      },
    );
    expect(status).toBe(200);
    expect(body.qtyEntregada).toBe(5);
    expect(body.entregadoAt).toBeTruthy();
  });

  it('200 nothing: qtyEntregada=0 es no-op; item queda pendiente', async () => {
    const app = buildApp();
    const item = await seedItem(app, 5);
    const { status, body } = await reqJson<RepartoItemResp>(
      app,
      '/tx/repartos/items/mark-delivered',
      {
        method: 'POST',
        headers: { ...jsonHdr, ...bearer(adminToken) },
        body: JSON.stringify({ repartoItemId: item.id, qtyEntregada: 0 }),
      },
    );
    expect(status).toBe(200);
    expect(body.qtyEntregada).toBe(0);
    expect(body.entregadoAt).toBeNull();
  });

  it('bypass fail-closed: header X-Internal-Call: true NO habilita el parcial', async () => {
    const app = buildApp();
    const item = await seedItem(app, 5);
    const { status, body } = await reqJson<ErrorResp>(
      app,
      '/tx/repartos/items/mark-delivered',
      {
        method: 'POST',
        headers: {
          ...jsonHdr,
          ...bearer(adminToken),
          'X-Internal-Call': 'true',
        },
        body: JSON.stringify({ repartoItemId: item.id, qtyEntregada: 2 }),
      },
    );
    expect(status).toBe(400);
    expect(body.code).toBe('reparto_partial_disabled');
  });

  it('404 reparto_item_not_found cuando el item no existe (bloqueo antes del repo)', async () => {
    const app = buildApp();
    const { status, body } = await reqJson<ErrorResp>(
      app,
      '/tx/repartos/items/mark-delivered',
      {
        method: 'POST',
        headers: { ...jsonHdr, ...bearer(adminToken) },
        body: JSON.stringify({ repartoItemId: 'fake-id', qtyEntregada: 3 }),
      },
    );
    expect(status).toBe(404);
    expect(body.code).toBe('reparto_item_not_found');
  });
});
