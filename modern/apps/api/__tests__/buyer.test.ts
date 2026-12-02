/**
 * R24 P9 — Tests de rutas /buyer.
 *
 * Con USE_PG=false (default en tests), el repo tira db-required y el
 * onError global responde 500. Los asserts de autorizacion (401/403)
 * siguen cubiertos porque el middleware corre antes del repo.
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

describe('GET /buyer (auth gates)', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/buyer');
    expect(res.status).toBe(401);
  });

  it('500 admin sin USE_PG (db-required)', async () => {
    const app = buildApp();
    const res = await app.request('/buyer', { headers: adminHeaders() });
    expect(res.status).toBe(500);
  });

  it('500 reader sin USE_PG (read global, mismo gate)', async () => {
    const app = buildApp();
    const res = await app.request('/buyer', { headers: readerHeaders() });
    expect(res.status).toBe(500);
  });

  it('500 vendedor sin USE_PG', async () => {
    const app = buildApp();
    const res = await app.request('/buyer', { headers: vendedorHeaders() });
    expect(res.status).toBe(500);
  });
});

describe('GET /buyer/:cardCode', () => {
  it('500 admin sin USE_PG', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/BUYER-001', { headers: adminHeaders() });
    expect(res.status).toBe(500);
  });
});

describe('POST /buyer/:cardCode (auth gates)', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/BUYER-001', { method: 'POST' });
    expect(res.status).toBe(401);
  });

  it('403 con role=reader (write solo admin)', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/BUYER-001', {
      method: 'POST',
      headers: { ...readerHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardCode: 'BUYER-001', windows: [] }),
    });
    expect(res.status).toBe(403);
  });

  it('403 con role=vendedor', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/BUYER-001', {
      method: 'POST',
      headers: { ...vendedorHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardCode: 'BUYER-001', windows: [] }),
    });
    expect(res.status).toBe(403);
  });

  it('400 admin con body invalido (Zod antes del repo)', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/BUYER-001', {
      method: 'POST',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ malformed: true }),
    });
    expect(res.status).toBe(400);
  });
});

describe('DELETE /buyer/:cardCode (auth gates)', () => {
  it('403 role=vendedor (write solo admin)', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/BUYER-001', {
      method: 'DELETE',
      headers: vendedorHeaders(),
    });
    expect(res.status).toBe(403);
  });

  it('500 admin sin USE_PG', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/BUYER-001', {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(500);
  });
});
