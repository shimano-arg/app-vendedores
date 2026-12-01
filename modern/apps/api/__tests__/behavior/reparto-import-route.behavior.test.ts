import { describe, it, expect } from 'vitest';
import { buildApp } from '../../src/app';
import { reqJson } from '../_helpers/request';
import { mintToken, bearer } from '../_helpers/jwt';

/**
 * R18 §10.5 — Tests endpoint POST /tx/repartos/import.
 */

function adminToken(): string {
  return mintToken({ sub: 'admin-1', role: 'admin', vendorKey: null });
}

function vendedorToken(): string {
  return mintToken({ sub: 'v-1', role: 'vendedor', vendorKey: 'v1' });
}

describe('POST /tx/repartos/import (R18 §10.5)', () => {
  it('rechaza sin auth (401)', async () => {
    const app = buildApp();
    const res = await app.request('/tx/repartos/import', {
      method: 'POST',
      headers: { 'Content-Type': 'text/csv' },
      body: 'sku,cantidad,destino,observacion\nSKU-1,10,DEP-12,',
    });
    expect(res.status).toBe(401);
  });

  it('rechaza rol vendedor (403)', async () => {
    const app = buildApp();
    const res = await app.request('/tx/repartos/import', {
      method: 'POST',
      headers: {
        'Content-Type': 'text/csv',
        ...bearer(vendedorToken()),
      },
      body: 'sku,cantidad,destino,observacion\nSKU-1,10,DEP-12,',
    });
    expect(res.status).toBe(403);
  });

  it('admin: acepta CSV valido', async () => {
    const app = buildApp();
    const { status, body } = await reqJson<{ rowsAccepted: number }>(
      app,
      '/tx/repartos/import',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'text/csv',
          ...bearer(adminToken()),
        },
        body: 'sku,cantidad,destino,observacion\nSKU-1,10,DEP-12,',
      },
    );
    expect(status).toBe(200);
    expect(body.rowsAccepted).toBe(1);
  });

  it('admin: errores en CSV devuelven 400', async () => {
    const app = buildApp();
    const res = await app.request('/tx/repartos/import', {
      method: 'POST',
      headers: {
        'Content-Type': 'text/csv',
        ...bearer(adminToken()),
      },
      body: 'sku,cantidad,destino,observacion\nSKU-1,-5,DEP-12,',
    });
    expect(res.status).toBe(400);
  });

  it('rechaza content-type no soportado', async () => {
    const app = buildApp();
    const res = await app.request('/tx/repartos/import', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/xml',
        ...bearer(adminToken()),
      },
      body: '<xml></xml>',
    });
    expect(res.status).toBe(415);
  });

  it('body vacio -> 400', async () => {
    const app = buildApp();
    const res = await app.request('/tx/repartos/import', {
      method: 'POST',
      headers: {
        'Content-Type': 'text/csv',
        ...bearer(adminToken()),
      },
      body: '',
    });
    expect(res.status).toBe(400);
  });

  it('body > 1MB -> 413', async () => {
    const app = buildApp();
    const big = 'sku,cantidad,destino,observacion\n' + 'x'.repeat(1_100_000);
    const res = await app.request('/tx/repartos/import', {
      method: 'POST',
      headers: {
        'Content-Type': 'text/csv',
        'Content-Length': String(big.length),
        ...bearer(adminToken()),
      },
      body: big,
    });
    expect(res.status).toBe(413);
  });
});
