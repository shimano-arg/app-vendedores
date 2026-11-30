import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { mintToken, bearer } from './_helpers/jwt';
import { FIXTURE_FORECAST_RUN, FIXTURE_FORECAST_SUBFAMILIAS } from '@shimano/shared';

function adminHeaders(): Record<string, string> {
  return bearer(mintToken({ role: 'admin', vendorKey: null }));
}
function readerHeaders(): Record<string, string> {
  return bearer(mintToken({ role: 'reader', vendorKey: null }));
}
function vendedorHeaders(): Record<string, string> {
  return bearer(mintToken({ role: 'vendedor', vendorKey: 'vendedor-1' }));
}

describe('GET /forecast', () => {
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

  it('200 admin devuelve todas las subfamilias', async () => {
    const app = buildApp();
    const res = await app.request('/forecast', { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { total: number; run: unknown };
    expect(json.total).toBe(FIXTURE_FORECAST_SUBFAMILIAS.length);
    expect(json.run).not.toBeNull();
  });

  it('filtra por minWape/maxWape', async () => {
    const app = buildApp();
    const res = await app.request('/forecast?minWape=0.3&maxWape=0.6', {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ wape: number | null }> };
    for (const f of json.data) {
      expect(f.wape).not.toBeNull();
      expect(f.wape!).toBeGreaterThanOrEqual(0.3);
      expect(f.wape!).toBeLessThanOrEqual(0.6);
    }
  });
});

describe('GET /forecast/by-slug/:slug', () => {
  it('200 devuelve shape completo', async () => {
    const app = buildApp();
    const res = await app.request('/forecast/by-slug/fx-reels-casting', {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { subfamiliaSlug: string; forecast: unknown[] };
    expect(json.subfamiliaSlug).toBe('fx-reels-casting');
    expect(json.forecast.length).toBe(6);
  });

  it('404 slug inexistente', async () => {
    const app = buildApp();
    const res = await app.request('/forecast/by-slug/ghost-slug', {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(404);
  });
});

describe('POST /forecast (upload run)', () => {
  it('201 admin happy path', async () => {
    const app = buildApp();
    const res = await app.request('/forecast', {
      method: 'POST',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        run: FIXTURE_FORECAST_RUN,
        subfamilias: FIXTURE_FORECAST_SUBFAMILIAS,
      }),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { ok: boolean; run: { versionId: string } };
    expect(json.ok).toBe(true);
    expect(json.run.versionId).toBe(FIXTURE_FORECAST_RUN.versionId);
  });

  it('400 run.nSubfamilias mismatch', async () => {
    const app = buildApp();
    const res = await app.request('/forecast', {
      method: 'POST',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        run: { ...FIXTURE_FORECAST_RUN, nSubfamilias: 99 },
        subfamilias: FIXTURE_FORECAST_SUBFAMILIAS,
      }),
    });
    expect(res.status).toBe(400);
  });
});

describe('GET /forecast/config/:bucket', () => {
  it('200 multipliers', async () => {
    const app = buildApp();
    const res = await app.request('/forecast/config/multipliers', {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ bucket: string }>; bucket: string };
    expect(json.bucket).toBe('multipliers');
    for (const c of json.data) expect(c.bucket).toBe('multipliers');
  });

  it('400 bucket invalido', async () => {
    const app = buildApp();
    const res = await app.request('/forecast/config/foobar', {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(400);
  });
});
