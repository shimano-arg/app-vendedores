import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { mintToken, bearer } from './_helpers/jwt';
import { FIXTURE_BUYER_STATS } from '@shimano/shared';

function adminHeaders(): Record<string, string> {
  return bearer(mintToken({ role: 'admin', vendorKey: null }));
}
function readerHeaders(): Record<string, string> {
  return bearer(mintToken({ role: 'reader', vendorKey: null }));
}
function vendedorHeaders(): Record<string, string> {
  return bearer(mintToken({ role: 'vendedor', vendorKey: 'vendedor-1' }));
}

describe('GET /buyer', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/buyer');
    expect(res.status).toBe(401);
  });

  it('200 con role=admin', async () => {
    const app = buildApp();
    const res = await app.request('/buyer', { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { total: number };
    expect(json.total).toBe(FIXTURE_BUYER_STATS.length);
  });

  it('200 con role=reader (lectura global, regla legacy)', async () => {
    const app = buildApp();
    const res = await app.request('/buyer', { headers: readerHeaders() });
    expect(res.status).toBe(200);
  });

  it('200 con role=vendedor (lectura global)', async () => {
    const app = buildApp();
    const res = await app.request('/buyer', { headers: vendedorHeaders() });
    expect(res.status).toBe(200);
  });
});

describe('GET /buyer/:cardCode', () => {
  it('200 devuelve shape completo para admin', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/BUYER-FX-001', { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { cardCode: string; windows: unknown[] };
    expect(json.cardCode).toBe('BUYER-FX-001');
    expect(Array.isArray(json.windows)).toBe(true);
  });

  it('404 cardCode inexistente', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/GHOST-999', { headers: adminHeaders() });
    expect(res.status).toBe(404);
  });
});

describe('POST /buyer/:cardCode', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/BUYER-FX-001', { method: 'POST' });
    expect(res.status).toBe(401);
  });

  it('403 con role=reader (write solo admin)', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/BUYER-FX-001', {
      method: 'POST',
      headers: { ...readerHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(FIXTURE_BUYER_STATS[0]),
    });
    expect(res.status).toBe(403);
  });

  it('403 con role=vendedor', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/BUYER-FX-001', {
      method: 'POST',
      headers: { ...vendedorHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(FIXTURE_BUYER_STATS[0]),
    });
    expect(res.status).toBe(403);
  });

  it('400 cardCode del param != body', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/BUYER-FX-999', {
      method: 'POST',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(FIXTURE_BUYER_STATS[0]),
    });
    expect(res.status).toBe(400);
  });

  it('201 admin happy path con fixtures', async () => {
    const app = buildApp();
    const payload = FIXTURE_BUYER_STATS[0]!;
    const res = await app.request(`/buyer/${payload.cardCode}`, {
      method: 'POST',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { cardCode: string };
    expect(json.cardCode).toBe(payload.cardCode);
  });
});

describe('DELETE /buyer/:cardCode', () => {
  it('403 role=vendedor', async () => {
    const app = buildApp();
    const res = await app.request('/buyer/BUYER-FX-001', {
      method: 'DELETE',
      headers: vendedorHeaders(),
    });
    expect(res.status).toBe(403);
  });

  it('200 admin + 404 inexistente', async () => {
    const app = buildApp();
    const ok = await app.request('/buyer/BUYER-FX-001', {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(ok.status).toBe(200);
    const notFound = await app.request('/buyer/GHOST-999', {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(notFound.status).toBe(404);
  });
});
