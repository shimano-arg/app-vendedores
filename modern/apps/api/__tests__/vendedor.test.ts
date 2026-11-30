import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';

describe('GET /vendedor (listado)', () => {
  it('sin filtros devuelve los 3 fixtures', async () => {
    const app = buildApp();
    const res = await app.request('/vendedor');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: unknown[]; total: number };
    expect(json.total).toBe(3);
    expect(json.data.length).toBe(3);
  });

  it('filtra activo=true devuelve 2', async () => {
    const app = buildApp();
    const res = await app.request('/vendedor?activo=true');
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: Array<{ activo: boolean }>;
      total: number;
    };
    expect(json.total).toBe(2);
    for (const v of json.data) {
      expect(v.activo).toBe(true);
    }
  });

  it('filtra por zona=CABA', async () => {
    const app = buildApp();
    const res = await app.request('/vendedor?zona=CABA');
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: Array<{ zona: string | null }>;
      total: number;
    };
    expect(json.total).toBe(1);
    expect(json.data[0]?.zona).toBe('CABA');
  });
});
