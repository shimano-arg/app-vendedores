import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { mintToken, bearer } from './_helpers/jwt';

/**
 * R14 §10 Bloque A — Tests integracion endpoint /usuarios.
 *
 * Reglas:
 *   - sin token: 401.
 *   - rol != admin: 403.
 *   - admin: acceso full (list/get/create/update/delete).
 */

function adminHeaders(): Record<string, string> {
  return bearer(mintToken({ role: 'admin', vendorKey: null }));
}

function vendedorHeaders(): Record<string, string> {
  return bearer(mintToken({ role: 'vendedor', vendorKey: 'vendedor-1' }));
}

function readerHeaders(): Record<string, string> {
  return bearer(mintToken({ role: 'reader', vendorKey: null }));
}

describe('GET /usuarios (listado)', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios');
    expect(res.status).toBe(401);
  });

  it('403 con role=reader', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios', { headers: readerHeaders() });
    expect(res.status).toBe(403);
  });

  it('403 con role=vendedor', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios', { headers: vendedorHeaders() });
    expect(res.status).toBe(403);
  });

  it('200 con role=admin lista todos', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios', { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: unknown[]; total: number };
    expect(json.total).toBeGreaterThanOrEqual(6);
  });

  it('filtra por role=vendedor devuelve solo vendedores', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios?role=vendedor', { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ role: string }> };
    for (const u of json.data) {
      expect(u.role).toBe('vendedor');
    }
  });

  it('filtra por active=false (bajas)', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios?active=false', { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ active: boolean }>; total: number };
    expect(json.total).toBeGreaterThanOrEqual(1);
    for (const u of json.data) {
      expect(u.active).toBe(false);
    }
  });

  it('busqueda por q=admin matchea', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios?q=Admin', { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ displayName: string | null }>; total: number };
    expect(json.total).toBeGreaterThanOrEqual(1);
  });

  it('rechaza query invalida (role=viewer)', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios?role=viewer', { headers: adminHeaders() });
    expect(res.status).toBe(400);
  });
});

describe('GET /usuarios/:uid (detalle)', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios/uid-admin-1');
    expect(res.status).toBe(401);
  });

  it('200 admin obtiene fixture admin', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios/uid-admin-1', { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { uid: string; role: string };
    expect(json.uid).toBe('uid-admin-1');
    expect(json.role).toBe('admin');
  });

  it('404 cuando no existe', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios/uid-ghost', { headers: adminHeaders() });
    expect(res.status).toBe(404);
  });

  it('403 con role=vendedor', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios/uid-admin-1', { headers: vendedorHeaders() });
    expect(res.status).toBe(403);
  });
});

describe('POST /usuarios (crear)', () => {
  it('201 admin crea reader', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios', {
      method: 'POST',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uid: 'uid-new-created-1',
        email: 'new1@example.test',
        displayName: 'Nuevo Reader',
        role: 'reader',
        vendorKey: null,
        active: true,
      }),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { uid: string; role: string };
    expect(json.uid).toBe('uid-new-created-1');
    expect(json.role).toBe('reader');
  });

  it('400 payload invalido (admin + vendorKey)', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios', {
      method: 'POST',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uid: 'uid-bad',
        email: null,
        displayName: 'X',
        role: 'admin',
        vendorKey: 'vendedor-1',
        active: true,
      }),
    });
    expect(res.status).toBe(400);
  });

  it('409 cuando uid ya existe', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios', {
      method: 'POST',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uid: 'uid-admin-1', // ya existe en fixtures
        email: 'dup@example.test',
        displayName: 'Dup',
        role: 'admin',
        vendorKey: null,
        active: true,
      }),
    });
    expect(res.status).toBe(409);
  });

  it('403 con role=vendedor', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios', {
      method: 'POST',
      headers: { ...vendedorHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uid: 'uid-x',
        email: null,
        displayName: 'X',
        role: 'reader',
        vendorKey: null,
        active: true,
      }),
    });
    expect(res.status).toBe(403);
  });
});

describe('PUT /usuarios/:uid (actualizar)', () => {
  it('200 admin renombra displayName', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios/uid-admin-1', {
      method: 'PUT',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Renombrado' }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { displayName: string };
    expect(json.displayName).toBe('Renombrado');
  });

  it('404 cuando uid no existe', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios/uid-ghost', {
      method: 'PUT',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'X' }),
    });
    expect(res.status).toBe(404);
  });

  it('400 patch invalido (role unknown)', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios/uid-admin-1', {
      method: 'PUT',
      headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'viewer' }),
    });
    expect(res.status).toBe(400);
  });

  it('403 vendedor NO puede PUT', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios/uid-admin-1', {
      method: 'PUT',
      headers: { ...vendedorHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'X' }),
    });
    expect(res.status).toBe(403);
  });
});

describe('DELETE /usuarios/:uid (soft delete)', () => {
  it('200 admin desactiva', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios/uid-reader-1', {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; user: { active: boolean } };
    expect(json.ok).toBe(true);
    expect(json.user.active).toBe(false);
  });

  it('404 cuando uid no existe', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios/uid-ghost', {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(404);
  });

  it('403 con role=reader', async () => {
    const app = buildApp();
    const res = await app.request('/usuarios/uid-admin-1', {
      method: 'DELETE',
      headers: readerHeaders(),
    });
    expect(res.status).toBe(403);
  });
});
