import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';

describe('GET /productos', () => {
  it('devuelve listado paginado con defaults (limit 50, offset 0)', async () => {
    const app = buildApp();
    const res = await app.request('/productos');
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: unknown[];
      total: number;
      limit: number;
      offset: number;
    };
    expect(Array.isArray(json.data)).toBe(true);
    expect(json.limit).toBe(50);
    expect(json.offset).toBe(0);
    expect(json.total).toBeGreaterThanOrEqual(json.data.length);
  });

  it('filtra por marca=SHIMANO', async () => {
    const app = buildApp();
    const res = await app.request('/productos?marca=SHIMANO');
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: Array<{ marca: string | null }>;
    };
    expect(json.data.length).toBeGreaterThan(0);
    for (const p of json.data) {
      expect(p.marca).toBe('SHIMANO');
    }
  });

  it('filtra por activo=false', async () => {
    const app = buildApp();
    const res = await app.request('/productos?activo=false');
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: Array<{ activo: boolean }>;
    };
    expect(json.data.length).toBeGreaterThan(0);
    for (const p of json.data) {
      expect(p.activo).toBe(false);
    }
  });

  it('busqueda q=Reel devuelve SKU-DEMO-001', async () => {
    const app = buildApp();
    const res = await app.request('/productos?q=reel');
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: Array<{ sku: string; nombre: string }>;
    };
    expect(json.data.some((p) => p.sku === 'SKU-DEMO-001')).toBe(true);
  });

  it('paginacion limit=1 offset=0 devuelve 1 item', async () => {
    const app = buildApp();
    const res = await app.request('/productos?limit=1&offset=0');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: unknown[]; total: number };
    expect(json.data.length).toBe(1);
  });

  it('rechaza limit > 200 con 400', async () => {
    const app = buildApp();
    const res = await app.request('/productos?limit=9999');
    expect(res.status).toBe(400);
  });
});

describe('GET /productos/:sku', () => {
  it('devuelve producto por SKU exacto', async () => {
    const app = buildApp();
    const res = await app.request('/productos/SKU-DEMO-001');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { sku: string };
    expect(json.sku).toBe('SKU-DEMO-001');
  });

  it('match case-insensitive', async () => {
    const app = buildApp();
    const res = await app.request('/productos/sku-demo-001');
    expect(res.status).toBe(200);
  });

  it('devuelve 404 para SKU inexistente', async () => {
    const app = buildApp();
    const res = await app.request('/productos/SKU-NOT-FOUND');
    expect(res.status).toBe(404);
  });

  it('rechaza SKU con formato invalido con 400', async () => {
    const app = buildApp();
    // El parametro :sku se hace URL-encode igual, pero caracteres invalidos rompen regex.
    const res = await app.request('/productos/x');
    expect(res.status).toBe(400);
  });
});
