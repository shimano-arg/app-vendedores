/**
 * R24 P9 — Tests de rutas /forecast.
 *
 * Con USE_PG=false (default en tests), el repo tira db-required y el
 * onError global devuelve 500. Los asserts de autorizacion (401/403)
 * siguen funcionando porque el middleware corre antes del repo.
 *
 * Tests PG-real de persistencia viven en behavioral/ (REQUIRE_PG=1).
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
function vendedorHeaders(): Record<string, string> {
  return bearer(mintToken({ role: 'vendedor', vendorKey: 'vendedor-1' }));
}

describe('GET /forecast (auth gates)', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/forecast');
    expect(res.status).toBe(401);
  });

  it('403 con role=reader (Mariano-only → admin)', async () => {
    const app = buildApp();
    const res = await app.request('/forecast', { headers: readerHeaders() });
    expect(res.status).toBe(403);
  });

  it('403 con role=vendedor', async () => {
    const app = buildApp();
    const res = await app.request('/forecast', { headers: vendedorHeaders() });
    expect(res.status).toBe(403);
  });

  it('admin sin USE_PG devuelve 500 (db-required post R24 P9)', async () => {
    const app = buildApp();
    const res = await app.request('/forecast', { headers: adminHeaders() });
    // En este scaffold USE_PG=false por default: el repo tira error y
    // el onError responde 500 con shape { error, requestId }.
    expect(res.status).toBe(500);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe('internal_error');
  });
});

describe('GET /forecast/by-slug/:slug', () => {
  it('500 admin sin USE_PG (repo requires db)', async () => {
    const app = buildApp();
    const res = await app.request('/forecast/by-slug/demo-slug-01', {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(500);
  });

  it('400 slug invalido (Zod corre antes del repo)', async () => {
    const app = buildApp();
    const res = await app.request(`/forecast/by-slug/${'x'.repeat(200)}`, {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(400);
  });
});

describe('POST /forecast (upload run) auth-gated', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/forecast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(401);
  });

  it('400 con body invalido (Zod corre antes del repo)', async () => {
    const app = buildApp();
    const res = await app.request('/forecast', {
      method: 'POST',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ bad: 'payload' }),
    });
    expect(res.status).toBe(400);
  });
});

describe('GET /forecast/config/:bucket', () => {
  it('500 admin sin USE_PG', async () => {
    const app = buildApp();
    const res = await app.request('/forecast/config/multipliers', {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(500);
  });

  it('400 bucket invalido (Zod corre antes del repo)', async () => {
    const app = buildApp();
    const res = await app.request('/forecast/config/foobar', {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(400);
  });
});
