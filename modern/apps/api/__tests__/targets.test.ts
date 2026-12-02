/**
 * R24 P9 — Tests de rutas /targets y /target-altas.
 *
 * Con USE_PG=false (default en tests), el repo tira db-required y el
 * onError global responde 500. Los asserts de autorizacion (401/403)
 * siguen cubiertos porque el middleware corre antes del repo.
 *
 * Tests de persistencia PG viven en `targets-persist-sql.behavior.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { mintToken, bearer } from './_helpers/jwt';

function adminHeaders(): Record<string, string> {
  return bearer(mintToken({ role: 'admin', vendorKey: null }));
}
function readerHeaders(): Record<string, string> {
  return bearer(mintToken({ role: 'reader', vendorKey: null }));
}
function vendedor1Headers(): Record<string, string> {
  return bearer(mintToken({ role: 'vendedor', vendorKey: 'vendedor-1' }));
}

describe('GET /targets (auth gates)', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/targets');
    expect(res.status).toBe(401);
  });

  it('vendedor pidiendo otro vendedorId → 403 (chequeo antes del repo)', async () => {
    const app = buildApp();
    const res = await app.request('/targets?vendedorId=vendedor-2', {
      headers: vendedor1Headers(),
    });
    expect(res.status).toBe(403);
  });

  it('500 admin sin USE_PG (db-required)', async () => {
    const app = buildApp();
    const res = await app.request('/targets', { headers: adminHeaders() });
    expect(res.status).toBe(500);
  });

  it('500 reader sin USE_PG', async () => {
    const app = buildApp();
    const res = await app.request('/targets', { headers: readerHeaders() });
    expect(res.status).toBe(500);
  });
});

describe('GET /targets/:vendedorId/:year/:month', () => {
  it('500 admin sin USE_PG', async () => {
    const app = buildApp();
    const res = await app.request('/targets/vendedor-1/2026/10', {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(500);
  });

  it('vendedor pidiendo otro vendedorId → 403', async () => {
    const app = buildApp();
    const res = await app.request('/targets/vendedor-2/2026/11', {
      headers: vendedor1Headers(),
    });
    expect(res.status).toBe(403);
  });
});

describe('PUT /targets/:vendedorId/:year/:month (auth gates)', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/targets/vendedor-1/2026/5', { method: 'PUT' });
    expect(res.status).toBe(401);
  });

  it('403 vendedor (requiere admin)', async () => {
    const app = buildApp();
    const res = await app.request('/targets/vendedor-1/2026/5', {
      method: 'PUT',
      headers: { ...vendedor1Headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetByFamily: { REEL: 100, CANAS: 50, LINEAS: 25 },
        targetVisitas: null,
        updatedBy: 'x',
        updatedByEmail: null,
      }),
    });
    expect(res.status).toBe(403);
  });

  it('400 month fuera de rango (Zod antes del repo)', async () => {
    const app = buildApp();
    const res = await app.request('/targets/vendedor-1/2026/12', {
      method: 'PUT',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetByFamily: { REEL: 100, CANAS: 50, LINEAS: 25 },
        targetVisitas: null,
        updatedBy: null,
        updatedByEmail: null,
      }),
    });
    expect(res.status).toBe(400);
  });
});

describe('GET /targets/:vendedorId/cumulative/:year/:through', () => {
  it('500 admin sin USE_PG', async () => {
    const app = buildApp();
    const res = await app.request('/targets/vendedor-1/cumulative/2026/11', {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(500);
  });

  it('403 vendedor pidiendo otro', async () => {
    const app = buildApp();
    const res = await app.request('/targets/vendedor-2/cumulative/2026/11', {
      headers: vendedor1Headers(),
    });
    expect(res.status).toBe(403);
  });
});

describe('Target Altas (auth gates)', () => {
  it('GET 401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/target-altas/vendedor-1/2026/10');
    expect(res.status).toBe(401);
  });

  it('GET 403 reader (legacy requiere AG/interno/vendor)', async () => {
    const app = buildApp();
    const res = await app.request('/target-altas/vendedor-1/2026/10', {
      headers: readerHeaders(),
    });
    expect(res.status).toBe(403);
  });

  it('GET 500 admin sin USE_PG', async () => {
    const app = buildApp();
    const res = await app.request('/target-altas/vendedor-1/2026/10', {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(500);
  });

  it('GET 403 vendedor pidiendo otro', async () => {
    const app = buildApp();
    const res = await app.request('/target-altas/vendedor-2/2026/11', {
      headers: vendedor1Headers(),
    });
    expect(res.status).toBe(403);
  });

  it('PUT 500 admin array vacio (requiere PG post R24 P9)', async () => {
    const app = buildApp();
    const res = await app.request('/target-altas/vendedor-1/2026/5', {
      method: 'PUT',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ altaIds: [], updatedBy: null }),
    });
    expect(res.status).toBe(500);
  });
});
