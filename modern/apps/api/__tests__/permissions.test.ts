import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { mintToken, bearer } from './_helpers/jwt';

/**
 * R14 §10 Bloque A — Tests endpoint /permisos.
 *
 * Reglas:
 *   - sin token: 401.
 *   - cualquier rol autenticado: lee el catalogo (no es sensible).
 *   - /permisos/for-role?role=X cross-rol: solo admin.
 */

function tokenFor(role: 'admin' | 'vendedor' | 'reader' | 'vde', vendorKey: string | null = null) {
  return bearer(mintToken({ role, vendorKey }));
}

describe('GET /permisos (catalogo)', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/permisos');
    expect(res.status).toBe(401);
  });

  it('200 admin obtiene grid full', async () => {
    const app = buildApp();
    const res = await app.request('/permisos', { headers: tokenFor('admin') });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { total: number };
    expect(json.total).toBeGreaterThanOrEqual(30);
  });

  it('200 reader tambien puede leer el catalogo', async () => {
    const app = buildApp();
    const res = await app.request('/permisos', { headers: tokenFor('reader') });
    expect(res.status).toBe(200);
  });

  it('200 vendedor tambien puede leer el catalogo', async () => {
    const app = buildApp();
    const res = await app.request('/permisos', { headers: tokenFor('vendedor', 'vendedor-1') });
    expect(res.status).toBe(200);
  });

  it('filtra por resource=clientes', async () => {
    const app = buildApp();
    const res = await app.request('/permisos?resource=clientes', { headers: tokenFor('admin') });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ resource: string }> };
    for (const p of json.data) {
      expect(p.resource).toBe('clientes');
    }
  });

  it('filtra por action=delete', async () => {
    const app = buildApp();
    const res = await app.request('/permisos?action=delete', { headers: tokenFor('admin') });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ role: string; action: string }> };
    for (const p of json.data) {
      expect(p.action).toBe('delete');
      expect(p.role).toBe('admin'); // only admin deletes
    }
  });

  it('rechaza resource invalido con 400', async () => {
    const app = buildApp();
    const res = await app.request('/permisos?resource=facturas', { headers: tokenFor('admin') });
    expect(res.status).toBe(400);
  });
});

describe('GET /permisos/for-role', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/permisos/for-role');
    expect(res.status).toBe(401);
  });

  it('200 sin ?role usa el role del token (admin)', async () => {
    const app = buildApp();
    const res = await app.request('/permisos/for-role', { headers: tokenFor('admin') });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { role: string; resources: string[] };
    expect(json.role).toBe('admin');
    expect(json.resources.length).toBe(7);
  });

  it('200 sin ?role vendedor devuelve recursos propios', async () => {
    const app = buildApp();
    const res = await app.request('/permisos/for-role', {
      headers: tokenFor('vendedor', 'vendedor-1'),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { role: string; resources: string[] };
    expect(json.role).toBe('vendedor');
    expect(json.resources).not.toContain('usuarios');
  });

  it('200 admin puede consultar ?role=reader', async () => {
    const app = buildApp();
    const res = await app.request('/permisos/for-role?role=reader', {
      headers: tokenFor('admin'),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { role: string };
    expect(json.role).toBe('reader');
  });

  it('403 vendedor NO puede consultar ?role=admin', async () => {
    const app = buildApp();
    const res = await app.request('/permisos/for-role?role=admin', {
      headers: tokenFor('vendedor', 'vendedor-1'),
    });
    expect(res.status).toBe(403);
  });

  it('400 ?role invalido', async () => {
    const app = buildApp();
    const res = await app.request('/permisos/for-role?role=viewer', {
      headers: tokenFor('admin'),
    });
    expect(res.status).toBe(400);
  });

  it('200 vendedor con ?role=vendedor (mismo rol: ok)', async () => {
    const app = buildApp();
    const res = await app.request('/permisos/for-role?role=vendedor', {
      headers: tokenFor('vendedor', 'vendedor-1'),
    });
    expect(res.status).toBe(200);
  });
});
