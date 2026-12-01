import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchApi, mutateApi } from '../lib/api-client';

describe('fetchApi', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('devuelve ok con el body parseado', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        ({ ok: true, status: 200, json: async () => ({ foo: 'bar' }) }) as unknown as Response,
      ),
    );
    const r = await fetchApi<{ foo: string }>('/x');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.foo).toBe('bar');
  });

  it('propaga error con status + error + code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        ({
          ok: false,
          status: 401,
          json: async () => ({ error: 'unauthorized', code: 'missing_token' }),
        }) as unknown as Response,
      ),
    );
    const r = await fetchApi('/x');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.status).toBe(401);
      expect(r.error.error).toBe('unauthorized');
      expect(r.error.code).toBe('missing_token');
    }
  });

  it('devuelve network_error si fetch throwea', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('boom');
      }),
    );
    const r = await fetchApi('/x');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.status).toBe(0);
      expect(r.error.error).toBe('network_error');
    }
  });

  it('agrega Authorization si hay token', async () => {
    const mock = vi.fn(async () =>
      ({ ok: true, status: 200, json: async () => ({}) }) as unknown as Response,
    );
    vi.stubGlobal('fetch', mock);
    await fetchApi('/x', { token: 'tk123' });
    const init = (mock.mock.calls[0] as unknown as [string, RequestInit])[1];
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tk123');
  });
});

describe('mutateApi', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('POST por default con body JSON', async () => {
    const mock = vi.fn(async () =>
      ({ ok: true, status: 201, json: async () => ({ id: 'x' }) }) as unknown as Response,
    );
    vi.stubGlobal('fetch', mock);
    const r = await mutateApi<{ id: string }>('/tx/pedidos', { body: { a: 1 } });
    expect(r.ok).toBe(true);
    const init = (mock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ a: 1 }));
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('DELETE sin body no envia Content-Type', async () => {
    const mock = vi.fn(async () =>
      ({ ok: true, status: 200, json: async () => ({ id: 'x' }) }) as unknown as Response,
    );
    vi.stubGlobal('fetch', mock);
    await mutateApi('/tx/pedidos/1', { method: 'DELETE' });
    const init = (mock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.method).toBe('DELETE');
    expect(init.body).toBeUndefined();
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBeUndefined();
  });

  it('propaga 409 conflict con code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        ({
          ok: false,
          status: 409,
          json: async () => ({ error: 'conflict', code: 'insufficient_stock' }),
        }) as unknown as Response,
      ),
    );
    const r = await mutateApi('/tx/pedidos/1/confirm', { body: {} });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.status).toBe(409);
      expect(r.error.code).toBe('insufficient_stock');
    }
  });

  it('propaga network error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    );
    const r = await mutateApi('/tx/pedidos');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.error).toBe('network_error');
  });

  it('agrega Authorization Bearer si hay token', async () => {
    const mock = vi.fn(async () =>
      ({ ok: true, status: 201, json: async () => ({}) }) as unknown as Response,
    );
    vi.stubGlobal('fetch', mock);
    await mutateApi('/tx/pedidos', { body: { a: 1 }, token: 'tkABC' });
    const init = (mock.mock.calls[0] as unknown as [string, RequestInit])[1];
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tkABC');
  });
});
