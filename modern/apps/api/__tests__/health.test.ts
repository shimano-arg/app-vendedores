import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';

describe('GET /health', () => {
  it('responde 200 con status ok', async () => {
    const app = buildApp();
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { status: string; env: string };
    expect(json.status).toBe('ok');
    expect(['dev', 'test', 'staging', 'prod']).toContain(json.env);
  });
});

describe('GET /vendedor/:id', () => {
  it('devuelve vendedor-1 fixture', async () => {
    const app = buildApp();
    const res = await app.request('/vendedor/vendedor-1');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { id: string; activo: boolean };
    expect(json.id).toBe('vendedor-1');
    expect(json.activo).toBe(true);
  });

  it('devuelve 404 si no existe', async () => {
    const app = buildApp();
    const res = await app.request('/vendedor/no-existe');
    expect(res.status).toBe(404);
  });
});

describe('POST /pedidos', () => {
  it('rechaza payload invalido con 400', async () => {
    const app = buildApp();
    const res = await app.request('/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ foo: 'bar' }),
    });
    expect(res.status).toBe(400);
  });

  it('acepta payload valido y devuelve 201', async () => {
    const app = buildApp();
    const res = await app.request('/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [
          { sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 1234.5 },
        ],
      }),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { id: string; state: string };
    expect(json.id).toMatch(/^pedido-/);
    expect(json.state).toBe('pending');
  });
});
