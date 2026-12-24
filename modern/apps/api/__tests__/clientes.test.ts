import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';

describe('GET /clientes', () => {
  it('devuelve listado completo con defaults', async () => {
    const app = buildApp();
    const res = await app.request('/clientes');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: unknown[]; total: number };
    expect(Array.isArray(json.data)).toBe(true);
    expect(json.total).toBeGreaterThan(0);
  });

  it('filtra por vendedorId', async () => {
    const app = buildApp();
    const res = await app.request('/clientes?vendedorId=vendedor-1');
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: Array<{ vendedorId: string | null }>;
    };
    for (const cli of json.data) {
      expect(cli.vendedorId).toBe('vendedor-1');
    }
  });

  it('busqueda q=Cliente A devuelve cliente-a', async () => {
    const app = buildApp();
    const res = await app.request(`/clientes?q=${encodeURIComponent('Cliente A')}`);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ id: string }> };
    expect(json.data.some((c) => c.id === 'cliente-a')).toBe(true);
  });
});

describe('GET /clientes/:id', () => {
  it('devuelve cliente-a', async () => {
    const app = buildApp();
    const res = await app.request('/clientes/cliente-a');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { id: string; cardCode: string };
    expect(json.id).toBe('cliente-a');
    expect(json.cardCode).toBe('C00001');
  });

  it('devuelve 404 si no existe', async () => {
    const app = buildApp();
    const res = await app.request('/clientes/no-existe');
    expect(res.status).toBe(404);
  });
});
