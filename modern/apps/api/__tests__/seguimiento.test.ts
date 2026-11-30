import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { mintToken, bearer } from './_helpers/jwt';

/**
 * Tests end-to-end (API level) para R15 §9 Bloque C modulo 6.
 *
 * Cubre:
 *   - Auth: 401 sin token.
 *   - Role: 403 si rol no permitido.
 *   - Vendor scope: 403 cross-vendor.
 *   - Happy path admin + vendedor.
 *   - POST visits/tasks, GET agenda.
 */

describe('GET /seguimiento/visits auth', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/seguimiento/visits');
    expect(res.status).toBe(401);
  });

  it('403 con vendedor sin vendorKey', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-1', role: 'vendedor', vendorKey: null });
    const res = await app.request('/seguimiento/visits', { headers: bearer(token) });
    expect(res.status).toBe(403);
  });

  it('403 vendedor consultando otro vendedorId', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-1', role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/seguimiento/visits?vendedorId=vendedor-2', {
      headers: bearer(token),
    });
    expect(res.status).toBe(403);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe('vendor_scope_mismatch');
  });

  it('200 vendedor con su propio vendorKey ve solo las propias', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-1', role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/seguimiento/visits', { headers: bearer(token) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: Array<{ vendedorId: string }>;
      total: number;
    };
    for (const v of json.data) expect(v.vendedorId).toBe('vendedor-1');
  });

  it('200 admin ve todas', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin-1', role: 'admin', vendorKey: null });
    const res = await app.request('/seguimiento/visits', { headers: bearer(token) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: unknown[]; total: number };
    expect(Array.isArray(json.data)).toBe(true);
    expect(json.total).toBeGreaterThan(0);
  });

  it('200 reader puede listar', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'r-1', role: 'reader', vendorKey: null });
    const res = await app.request('/seguimiento/visits', { headers: bearer(token) });
    expect(res.status).toBe(200);
  });
});

describe('GET /seguimiento/visits/:id', () => {
  it('200 admin obtiene visit-1', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin-1', role: 'admin', vendorKey: null });
    const res = await app.request('/seguimiento/visits/visit-1', { headers: bearer(token) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { id: string };
    expect(json.id).toBe('visit-1');
  });

  it('404 visita inexistente', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin-1', role: 'admin', vendorKey: null });
    const res = await app.request('/seguimiento/visits/visit-no-existe', {
      headers: bearer(token),
    });
    expect(res.status).toBe(404);
  });

  it('403 vendedor consulta visit ajena', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-2', role: 'vendedor', vendorKey: 'vendedor-2' });
    // visit-1 pertenece a vendedor-1.
    const res = await app.request('/seguimiento/visits/visit-1', { headers: bearer(token) });
    expect(res.status).toBe(403);
  });
});

describe('POST /seguimiento/visits', () => {
  it('201 happy path vendedor crea visita propia', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-1', role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/seguimiento/visits', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clienteId: 'cliente-a',
        vendedorId: 'vendedor-1',
        interactionType: 'visita',
        ownerUid: 'u-1',
        createdByUid: 'u-1',
        onBehalfOf: false,
        fecha: '2026-11-29',
        tienda: 'Tienda Nueva',
      }),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { id: string; ownerUid: string; createdByUid: string };
    expect(json.id).toBeDefined();
    expect(json.ownerUid).toBe('u-1');
    expect(json.createdByUid).toBe('u-1');
  });

  it('403 vendedor intenta crear visita para otro vendor', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-1', role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/seguimiento/visits', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clienteId: 'cliente-c',
        vendedorId: 'vendedor-2',
        interactionType: 'visita',
        ownerUid: 'u-1',
        createdByUid: 'u-1',
        onBehalfOf: false,
        fecha: '2026-11-29',
        tienda: 'Tienda X',
      }),
    });
    expect(res.status).toBe(403);
  });

  it('spoof prevention: createdByUid se sobreescribe con auth.userId', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-real', role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/seguimiento/visits', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clienteId: 'cliente-a',
        vendedorId: 'vendedor-1',
        interactionType: 'visita',
        ownerUid: 'u-real',
        createdByUid: 'u-SPOOFED',
        onBehalfOf: false,
        fecha: '2026-11-29',
        tienda: 'Tienda Spoof',
      }),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { createdByUid: string };
    // Fue forzado a 'u-real' por el handler.
    expect(json.createdByUid).toBe('u-real');
  });

  it('400 input invalido (fecha mal formateada)', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin-1', role: 'admin', vendorKey: null });
    const res = await app.request('/seguimiento/visits', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clienteId: 'cliente-a',
        vendedorId: 'vendedor-1',
        interactionType: 'visita',
        ownerUid: 'u-1',
        createdByUid: 'u-1',
        onBehalfOf: false,
        fecha: '29-11-2026',
        tienda: 'X',
      }),
    });
    expect(res.status).toBe(400);
  });

  it('403 reader no puede crear', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'r-1', role: 'reader', vendorKey: null });
    const res = await app.request('/seguimiento/visits', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clienteId: 'cliente-a',
        vendedorId: 'vendedor-1',
        interactionType: 'visita',
        ownerUid: 'r-1',
        createdByUid: 'r-1',
        onBehalfOf: false,
        fecha: '2026-11-29',
        tienda: 'X',
      }),
    });
    expect(res.status).toBe(403);
  });
});

describe('GET /seguimiento/tasks', () => {
  it('200 admin ve todas', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin', role: 'admin', vendorKey: null });
    const res = await app.request('/seguimiento/tasks', { headers: bearer(token) });
    expect(res.status).toBe(200);
  });

  it('403 vendedor filtrando otro vendor', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-1', role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/seguimiento/tasks?vendedorId=vendedor-9', {
      headers: bearer(token),
    });
    expect(res.status).toBe(403);
  });

  it('200 vendedor ve solo tasks propias', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-1', role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/seguimiento/tasks', { headers: bearer(token) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ vendedorId: string }> };
    for (const t of json.data) expect(t.vendedorId).toBe('vendedor-1');
  });

  it('200 filtra por state=done', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin', role: 'admin', vendorKey: null });
    const res = await app.request('/seguimiento/tasks?state=done', { headers: bearer(token) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ state: string }> };
    for (const t of json.data) expect(t.state).toBe('done');
  });
});

describe('POST /seguimiento/tasks', () => {
  it('201 vendedor crea task propia', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-1', role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/seguimiento/tasks', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        title: 'Recordar algo',
        createdByUid: 'u-1',
      }),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { state: string; priority: string };
    expect(json.state).toBe('pending');
    expect(json.priority).toBe('normal');
  });

  it('403 vendedor crea task para otro vendor', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-1', role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/seguimiento/tasks', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vendedorId: 'vendedor-2',
        title: 'Spoof',
        createdByUid: 'u-1',
      }),
    });
    expect(res.status).toBe(403);
  });

  it('spoof prevention: createdByUid se sobreescribe', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'real', role: 'admin', vendorKey: null });
    const res = await app.request('/seguimiento/tasks', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        title: 'T',
        createdByUid: 'FAKE',
      }),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { createdByUid: string };
    expect(json.createdByUid).toBe('real');
  });

  it('400 title vacio', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin', role: 'admin', vendorKey: null });
    const res = await app.request('/seguimiento/tasks', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        title: '',
        createdByUid: 'admin',
      }),
    });
    expect(res.status).toBe(400);
  });
});

describe('GET /seguimiento/agenda', () => {
  it('200 admin ve agenda rango', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin', role: 'admin', vendorKey: null });
    const res = await app.request('/seguimiento/agenda?from=2026-11-01&to=2026-12-31', {
      headers: bearer(token),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: unknown[];
      rangeFrom: string;
      rangeTo: string;
    };
    expect(Array.isArray(json.data)).toBe(true);
    expect(json.rangeFrom).toBe('2026-11-01');
    expect(json.rangeTo).toBe('2026-12-31');
  });

  it('400 falta from/to', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin', role: 'admin', vendorKey: null });
    const res = await app.request('/seguimiento/agenda?from=2026-11-01', {
      headers: bearer(token),
    });
    expect(res.status).toBe(400);
  });

  it('403 vendedor consulta agenda de otro vendor', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-1', role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request(
      '/seguimiento/agenda?from=2026-11-01&to=2026-12-31&vendedorId=vendedor-2',
      { headers: bearer(token) },
    );
    expect(res.status).toBe(403);
  });

  it('200 vendedor ve su propia agenda sin especificar vendedorId', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-1', role: 'vendedor', vendorKey: 'vendedor-1' });
    const res = await app.request('/seguimiento/agenda?from=2026-11-01&to=2026-12-31', {
      headers: bearer(token),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ vendedorId: string }> };
    for (const i of json.data) expect(i.vendedorId).toBe('vendedor-1');
  });
});
