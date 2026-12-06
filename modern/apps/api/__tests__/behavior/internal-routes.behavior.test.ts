import { describe, it, expect, beforeAll } from 'vitest';
import { buildApp } from '../../src/app';
import { reqJson } from '../_helpers/request';
import { resetServiceTokenCache } from '../../src/middleware/service-token';

/**
 * R18 §9/§10 — Tests autenticacion endpoints internos.
 */

const EXPECTED_TOKEN = 'dev-only-service-token-nunca-usar-en-prod-xxxxxxxxxxxx';

beforeAll(() => {
  resetServiceTokenCache();
});

function serviceHeaders(token: string): Record<string, string> {
  return {
    'X-Service-Token': token,
    'Content-Type': 'application/json',
  };
}

describe('internal routes — service token auth', () => {
  it('rechaza request sin X-Service-Token (401 missing)', async () => {
    const app = buildApp();
    const { status, body } = await reqJson<{ code: string }>(
      app,
      '/internal/healthz',
      { method: 'GET' },
    );
    expect(status).toBe(401);
    expect(body.code).toBe('missing_service_token');
  });

  it('rechaza token invalido (401 invalid)', async () => {
    const app = buildApp();
    const { status, body } = await reqJson<{ code: string }>(
      app,
      '/internal/healthz',
      { method: 'GET', headers: { 'X-Service-Token': 'wrong-token-xxx' } },
    );
    expect(status).toBe(401);
    expect(body.code).toBe('invalid_service_token');
  });

  it('acepta token correcto', async () => {
    const app = buildApp();
    const { status, body } = await reqJson<{ ok: boolean }>(
      app,
      '/internal/healthz',
      { method: 'GET', headers: { 'X-Service-Token': EXPECTED_TOKEN } },
    );
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
  });

  it('auto-confirm endpoint responde con result shape', async () => {
    const app = buildApp();
    const { status, body } = await reqJson<{
      skipped: string | null;
      processed: number;
      confirmed: number;
    }>(app, '/internal/auto-confirm/run', {
      method: 'POST',
      headers: serviceHeaders(EXPECTED_TOKEN),
      body: JSON.stringify({ enabled: false }),
    });
    expect(status).toBe(200);
    expect(body.skipped).toBe('disabled');
    expect(body.processed).toBe(0);
  });

  it('waitlist-ttl endpoint acepta JSON', async () => {
    const app = buildApp();
    const { status, body } = await reqJson<{ detected: number }>(
      app,
      '/internal/waitlist-ttl/run',
      {
        method: 'POST',
        headers: serviceHeaders(EXPECTED_TOKEN),
        body: JSON.stringify({ olderDays: 365, dryRun: true }),
      },
    );
    expect(status).toBe(200);
    expect(typeof body.detected).toBe('number');
  });

  it('asig-ttl falla cerrado sin PG verificable', async () => {
    const app = buildApp();
    const { status, body } = await reqJson<{ error: string; retryable: boolean }>(
      app,
      '/internal/asig-ttl/run',
      {
        method: 'POST',
        headers: serviceHeaders(EXPECTED_TOKEN),
        body: JSON.stringify({ dryRun: true }),
      },
    );
    expect(status).toBe(503);
    expect(body.error).toBe('asig_ttl_requires_pg');
    expect(body.retryable).toBe(true);
  });

  it('bo-asig-fifo rechaza payload sin sku', async () => {
    const app = buildApp();
    const res = await app.request('/internal/bo-asig-fifo/run', {
      method: 'POST',
      headers: serviceHeaders(EXPECTED_TOKEN),
      body: JSON.stringify({ newStockQty: 10 }),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('sap-outbox drain endpoint responde', async () => {
    const app = buildApp();
    const { status } = await reqJson(app, '/internal/sap-outbox/drain', {
      method: 'POST',
      headers: serviceHeaders(EXPECTED_TOKEN),
      body: JSON.stringify({ batchSize: 5 }),
    });
    expect(status).toBe(200);
  });

  it('notifications drain endpoint responde', async () => {
    const app = buildApp();
    const { status } = await reqJson(app, '/internal/notifications/drain', {
      method: 'POST',
      headers: serviceHeaders(EXPECTED_TOKEN),
      body: JSON.stringify({ batchSize: 5 }),
    });
    expect(status).toBe(200);
  });

  it('endpoints internal NO aceptan JWT usuario (requireServiceToken no es JWT)', async () => {
    const app = buildApp();
    // Simulamos un JWT valido que NO es service token.
    const { status, body } = await reqJson<{ code: string }>(
      app,
      '/internal/healthz',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer some.jwt.token',
        },
      },
    );
    expect(status).toBe(401);
    expect(body.code).toBe('missing_service_token');
  });
});
