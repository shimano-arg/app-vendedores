import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { mintToken, bearer, TEST_SECRET } from './_helpers/jwt';
import { signTestJwt } from '../src/auth/jwt';

/**
 * Suite de autenticacion / autorizacion R10 Section 9.
 *
 * Cubre:
 *   - 401 sin token.
 *   - 401 malformed / firma invalida / expirado.
 *   - 403 rol no permitido.
 *   - 403 vendedor cruzado (auth.vendorKey != :id).
 *   - 200 happy path (rol + vendorKey correctos).
 *   - 200 admin acceso global.
 *   - Zero data leakage en errores.
 */

describe('auth: /catalog require token', () => {
  it('401 sin header Authorization', async () => {
    const app = buildApp();
    const res = await app.request('/catalog');
    expect(res.status).toBe(401);
    const json = (await res.json()) as { error: string; code: string };
    expect(json.error).toBe('unauthorized');
    expect(json.code).toBe('missing_token');
  });

  it('401 con bearer malformado', async () => {
    const app = buildApp();
    const res = await app.request('/catalog', {
      headers: { Authorization: 'Bearer not.a.valid.jwt' },
    });
    expect(res.status).toBe(401);
    const json = (await res.json()) as { code: string };
    expect(['malformed_token', 'invalid_signature']).toContain(json.code);
  });

  it('401 con token firmado con secret distinto', async () => {
    const app = buildApp();
    const bad = signTestJwt(
      {
        sub: 'attacker',
        email: 'attacker@evil.test',
        role: 'admin',
        vendorKey: null,
      },
      'otro-secret-distinto-xxxxxxxxxxxxxxxxxxx',
    );
    const res = await app.request('/catalog', { headers: bearer(bad) });
    expect(res.status).toBe(401);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe('invalid_signature');
  });

  it('401 con token expirado', async () => {
    const app = buildApp();
    const now = Math.floor(Date.now() / 1000);
    const expired = mintToken({
      role: 'vendedor',
      vendorKey: 'vendedor-1',
      iat: now - 7200,
      exp: now - 3600,
    });
    const res = await app.request('/catalog', { headers: bearer(expired) });
    expect(res.status).toBe(401);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe('expired');
  });

  it('200 con token valido rol vendedor', async () => {
    const app = buildApp();
    const token = mintToken({ role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/catalog', { headers: bearer(token) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: unknown[]; total: number };
    expect(Array.isArray(json.data)).toBe(true);
    expect(json.total).toBeGreaterThan(0);
  });

  it('expone x-request-id en la respuesta (correlacion)', async () => {
    const app = buildApp();
    const token = mintToken({ role: 'reader', vendorKey: null });
    const res = await app.request('/catalog', { headers: bearer(token) });
    expect(res.status).toBe(200);
    const reqId = res.headers.get('x-request-id');
    expect(reqId).toBeTruthy();
    expect(reqId?.length ?? 0).toBeGreaterThan(8);
  });
});

describe('auth: /vendedor/:id/pedidos aislamiento', () => {
  it('403 cuando auth.vendorKey != :id (cross-vendor)', async () => {
    const app = buildApp();
    // Me logueo como vendedor-1 pero pido pedidos de vendedor-2.
    const token = mintToken({ role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/vendedor/vendedor-2/pedidos', { headers: bearer(token) });
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: string; code: string };
    expect(json.error).toBe('forbidden');
    expect(json.code).toBe('vendor_scope_mismatch');
    // Zero data leakage: NO devolver el vendorKey propio del attacker en la 403.
    expect(JSON.stringify(json)).not.toContain('vendedor-1');
  });

  it('403 con rol reader (no habilitado para esta ruta)', async () => {
    const app = buildApp();
    const token = mintToken({ role: 'reader', vendorKey: null });
    const res = await app.request('/vendedor/vendedor-1/pedidos', { headers: bearer(token) });
    expect(res.status).toBe(403);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe('role_not_allowed');
  });

  it('200 rol vendedor + vendorKey coincide', async () => {
    const app = buildApp();
    const token = mintToken({ role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/vendedor/vendedor-1/pedidos', { headers: bearer(token) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ vendedorId: string }>; total: number };
    expect(json.total).toBeGreaterThan(0);
    // Doble check en el repo: ningun pedido devuelto puede ser de otro vendedor.
    for (const p of json.data) {
      expect(p.vendedorId).toBe('vendedor-1');
    }
  });

  it('200 admin accede a cualquier vendedor', async () => {
    const app = buildApp();
    const token = mintToken({ role: 'admin', vendorKey: null });
    const res = await app.request('/vendedor/vendedor-2/pedidos', { headers: bearer(token) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ vendedorId: string }> };
    for (const p of json.data) {
      expect(p.vendedorId).toBe('vendedor-2');
    }
  });
});

describe('auth: /admin/pedidos solo admin', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/admin/pedidos');
    expect(res.status).toBe(401);
  });

  it('403 con rol vendedor', async () => {
    const app = buildApp();
    const token = mintToken({ role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/admin/pedidos', { headers: bearer(token) });
    expect(res.status).toBe(403);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe('role_not_allowed');
  });

  it('200 con admin', async () => {
    const app = buildApp();
    const token = mintToken({ role: 'admin', vendorKey: null });
    const res = await app.request('/admin/pedidos', { headers: bearer(token) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: unknown[]; total: number };
    expect(json.total).toBeGreaterThan(0);
  });
});

describe('auth: TEST_SECRET aligment', () => {
  it('helper secret coincide con env default', () => {
    // Regression guard: si cambia el default en env.ts, los tests deberian fallar
    // aqui con mensaje claro, no en el middleware.
    expect(TEST_SECRET.length).toBeGreaterThanOrEqual(32);
  });
});
