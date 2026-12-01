/**
 * R17 Frente C — Tests de comportamiento (auth/authz) sobre /tx/*.
 *
 * Valida R17 §8 (control de accesos horizontales y verticales) +
 * R17 §7.21 (roles y permisos).
 *
 * Cubre:
 *   - 401 si falta Authorization sobre /tx/*.
 *   - 403 si rol no permitido para la accion (vertical).
 *   - 403 si vendedor intenta ver pedido de otro vendedor (horizontal).
 *   - 200 admin puede cruzar vendedor scope.
 *   - 200 vendedor sobre su propio recurso.
 *   - 403 confirm con vendedor cruzado.
 *   - 403 cancel con vendedor cruzado.
 *
 * NO escribe en legacy. Usa test-JWT emitido con el secret de dev.
 */

import { describe, it, expect } from 'vitest';
import { buildApp } from '../../src/app.js';
import { mintToken, bearer } from '../_helpers/jwt.js';

function makePedidoBody(vendedorId: string) {
  return {
    vendedorId,
    clienteId: 'cliente-a',
    lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 100 }],
  };
}

// ============================================================
// R17 §8 — 401 sobre /tx/* sin token
// ============================================================

describe('R17 §8 — Auth required en /tx/*', () => {
  it('POST /tx/pedidos sin token → 401 missing_token', async () => {
    const app = buildApp();
    const res = await app.request('/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makePedidoBody('v1')),
    });
    expect(res.status).toBe(401);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe('missing_token');
  });

  it('GET /tx/pedidos/:id sin token → 401', async () => {
    const app = buildApp();
    const res = await app.request('/tx/pedidos/pedido-123');
    expect(res.status).toBe(401);
  });

  it('POST /tx/pedidos/:id/confirm sin token → 401', async () => {
    const app = buildApp();
    const res = await app.request('/tx/pedidos/pedido-123/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(401);
  });

  it('bearer vacio → 401', async () => {
    const app = buildApp();
    const res = await app.request('/tx/pedidos/pedido-123', {
      headers: { Authorization: 'Bearer ' },
    });
    expect(res.status).toBe(401);
  });

  it('firma invalida → 401', async () => {
    const app = buildApp();
    const res = await app.request('/tx/pedidos/pedido-123', {
      headers: { Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.e30.notARealSignature' },
    });
    expect(res.status).toBe(401);
  });
});

// ============================================================
// R17 §8 — 403 rol no permitido (vertical)
// ============================================================

describe('R17 §8 — Autorizacion por rol (vertical)', () => {
  it('POST /tx/pedidos con rol vde → 200 (vde allowed)', async () => {
    const app = buildApp();
    const token = mintToken({ role: 'vde', vendorKey: 'v1' });
    const res = await app.request('/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(token) },
      body: JSON.stringify(makePedidoBody('v1')),
    });
    expect([200, 201]).toContain(res.status);
  });

  it('POST /tx/pedidos/:id/confirm con rol vde → 403 (solo admin+vendedor)', async () => {
    const app = buildApp();
    // Primero creamos pedido con vendedor para tener algo.
    const vendedorToken = mintToken({ role: 'vendedor', vendorKey: 'v1' });
    const resCreate = await app.request('/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify(makePedidoBody('v1')),
    });
    expect([200, 201]).toContain(resCreate.status);
    const pedido = (await resCreate.json()) as { id: string };

    const vdeToken = mintToken({ role: 'vde', vendorKey: 'v1' });
    const resConfirm = await app.request(`/tx/pedidos/${pedido.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vdeToken) },
      body: JSON.stringify({}),
    });
    expect(resConfirm.status).toBe(403);
    const json = (await resConfirm.json()) as { code: string };
    expect(json.code).toBe('role_not_allowed');
  });
});

// ============================================================
// R17 §8 — 403 scope horizontal (vendedor cruzado)
// ============================================================

describe('R17 §8 — Vendor scope horizontal', () => {
  it('vendedor v1 NO puede crear pedido para v2 → 403', async () => {
    const app = buildApp();
    const token = mintToken({ role: 'vendedor', vendorKey: 'v1' });
    const res = await app.request('/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(token) },
      body: JSON.stringify(makePedidoBody('v2')),
    });
    expect(res.status).toBe(403);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe('vendor_scope_mismatch');
  });

  it('admin SI puede crear pedido para cualquier v → 200', async () => {
    const app = buildApp();
    const token = mintToken({ role: 'admin', vendorKey: null });
    const res = await app.request('/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(token) },
      body: JSON.stringify(makePedidoBody('v-any')),
    });
    expect([200, 201]).toContain(res.status);
  });

  it('vendedor v1 NO puede leer pedido ajeno → 403', async () => {
    const app = buildApp();
    // Crear pedido de v2 con admin.
    const adminToken = mintToken({ role: 'admin', vendorKey: null });
    const resCreate = await app.request('/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify(makePedidoBody('v2')),
    });
    const pedido = (await resCreate.json()) as { id: string };

    // v1 intenta leerlo.
    const otherToken = mintToken({ role: 'vendedor', vendorKey: 'v1' });
    const res = await app.request(`/tx/pedidos/${pedido.id}`, {
      headers: bearer(otherToken),
    });
    expect(res.status).toBe(403);
  });

  it('vendedor SI puede leer su propio pedido → 200', async () => {
    const app = buildApp();
    const token = mintToken({ role: 'vendedor', vendorKey: 'v1' });
    const resCreate = await app.request('/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(token) },
      body: JSON.stringify(makePedidoBody('v1')),
    });
    const pedido = (await resCreate.json()) as { id: string };
    const res = await app.request(`/tx/pedidos/${pedido.id}`, {
      headers: bearer(token),
    });
    expect(res.status).toBe(200);
  });

  it('confirm cross-vendedor → 403 (acceso denegado)', async () => {
    const app = buildApp();
    // v1 crea.
    const t1 = mintToken({ role: 'vendedor', vendorKey: 'v1' });
    const rC = await app.request('/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(t1) },
      body: JSON.stringify(makePedidoBody('v1')),
    });
    const pedido = (await rC.json()) as { id: string };

    // v2 intenta confirmar.
    const t2 = mintToken({ role: 'vendedor', vendorKey: 'v2' });
    const res = await app.request(`/tx/pedidos/${pedido.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(t2) },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(403);
  });
});

// ============================================================
// R17 §7.21 — Roles y permisos: endpoints admin-only
// ============================================================

describe('R17 §7.21 — Endpoints admin-only', () => {
  it('ASIG assign admin-only → vendedor → 403', async () => {
    const app = buildApp();
    const token = mintToken({ role: 'vendedor', vendorKey: 'v1' });
    const res = await app.request('/tx/asig/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(token) },
      body: JSON.stringify({
        pedidoId: 'p-1',
        pedidoLineaId: 'l-1',
        sku: 'SKU-DEMO-001',
        qty: 1,
      }),
    });
    expect(res.status).toBe(403);
  });
});
