// API de Cartera sin emulador: servidor HTTP real (el mismo adaptador que usa
// la función) con autenticación y datos inventados.
import { createServer } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { crearManejador } from '../../functions/compilado/api.js';

const ORIGEN = 'https://app.ejemplo.test';
const cartera = (vendorKey) => ({
  vendorKey,
  vendorNameDisplay: vendorKey,
  snapshotAt: '2026-12-25T07:00:12.000Z',
  snapshotDate: '2026-12-25',
  counts: { total: 1 },
  clientes: [{ clientName: 'Cliente inventado', deudaAbierta: 10 }],
});

let docs;
let lecturas;
let base;
let servidor;
let falla;

const db = {
  doc: (ruta) => ({
    get: async () => {
      lecturas.push(ruta);
      if (falla) throw falla;
      return { exists: ruta in docs, data: () => docs[ruta] };
    },
  }),
  collection: (n) => ({
    doc: (id) => db.doc(`${n}/${id}`),
    select: (...campos) => ({
      get: async () => {
        lecturas.push(`${n}[${campos}]`);
        const propios = Object.keys(docs).filter((k) => k.startsWith(`${n}/`));
        return { docs: propios.map((k) => ({ exists: true, data: () => docs[k] })) };
      },
    }),
  }),
};
const auth = {
  verifyIdToken: async (t, revisarRevocada) => {
    if (t.startsWith('revocada-')) {
      if (revisarRevocada) throw Object.assign(new Error('x'), { code: 'auth/id-token-revoked' });
      return { uid: t.slice(9) };
    }
    if (!t.startsWith('ok-'))
      throw Object.assign(new Error('x'), { code: 'auth/id-token-expired' });
    return { uid: t.slice(3) };
  },
};

const pedir = (ruta, token, extra = {}) =>
  fetch(base + ruta, { ...extra, headers: token ? { Authorization: `Bearer ${token}` } : {} });

beforeAll(async () => {
  // Un manejador nuevo por pedido: el interruptor guardado no pasa de una prueba a otra.
  servidor = createServer((req, res) => crearManejador({ auth, db, origenes: [ORIGEN] })(req, res));
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
afterAll(() => new Promise((r) => servidor.close(r)));
beforeEach(() => {
  falla = null;
  lecturas = [];
  docs = {
    'app_config/feature_flags': { cartera_api_enabled: true },
    'roles/u-admin': { role: 'admin' },
    'roles/u-gerente': { role: 'gerente' },
    'roles/u-interno': { role: 'interno', vendor: 'INTERNO X' },
    'roles/u-vde': { role: 'vendedor', vendor: 'VENDEDOR Á' },
    'roles/u-vde-sin': { role: 'vendedor' },
    'roles/u-viewer': { role: 'viewer', vendor: 'VENDEDOR Á' },
    'roles/u-raro': { role: ['admin'] },
    'cartera_vendor/VENDEDOR Á': cartera('VENDEDOR Á'),
    'cartera_vendor/VENDEDOR B': cartera('VENDEDOR B'),
  };
});

const A = `/v1/cartera/${encodeURIComponent('VENDEDOR Á')}`;
const B = `/v1/cartera/${encodeURIComponent('VENDEDOR B')}`;

describe('GET /v1/cartera/:vendedor', () => {
  it.each([
    ['u-admin', 200, 200],
    ['u-gerente', 200, 200],
    ['u-interno', 200, 200],
    ['u-vde', 200, 403],
    ['u-vde-sin', 403, 403],
    ['u-viewer', 403, 403],
    ['u-raro', 403, 403],
    ['u-sin-rol', 403, 403],
  ])('%s: propia %i, ajena %i', async (uid, propia, ajena) => {
    expect((await pedir(A, `ok-${uid}`)).status).toBe(propia);
    lecturas = [];
    const r = await pedir(B, `ok-${uid}`);
    expect(r.status).toBe(ajena);
    if (ajena === 403) {
      expect(await r.json()).toEqual({ error: 'sin_permiso' });
      expect(lecturas).not.toContain('cartera_vendor/VENDEDOR B');
    }
  });

  it('devuelve el documento tal cual, sin guardar en caché', async () => {
    const r = await pedir(A, 'ok-u-vde');
    expect(await r.json()).toEqual(cartera('VENDEDOR Á'));
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(lecturas).toHaveLength(3); // interruptor, rol y documento
  });

  it.each([
    `/v1/cartera/${encodeURIComponent('VENDEDOR Á/otro/doc')}`,
    '/v1/cartera/%2e%2e%2froles%2fu-admin',
    `/v1/cartera/${'x'.repeat(201)}`,
  ])('clave que saldría de la colección: no lee nada de datos (%s)', async (ruta) => {
    for (const uid of ['u-admin', 'u-vde']) {
      lecturas = [];
      expect((await pedir(ruta, `ok-${uid}`)).status).toBeGreaterThanOrEqual(400);
      expect(lecturas.filter((l) => l.startsWith('cartera_vendor'))).toEqual([]);
    }
  });

  it('parámetros agregados al pedido no cambian el permiso', async () => {
    const r = await pedir(
      `${B}?vendedor=${encodeURIComponent('VENDEDOR Á')}&role=admin`,
      'ok-u-vde'
    );
    expect(r.status).toBe(403);
  });

  it('vendedor sin documento: 404', async () => {
    expect((await pedir('/v1/cartera/NADIE', 'ok-u-admin')).status).toBe(404);
  });
});

describe('GET /v1/cartera', () => {
  it('admin ve todas, sin clientes', async () => {
    const lista = await (await pedir('/v1/cartera', 'ok-u-admin')).json();
    expect(lista.map((x) => x.vendorKey)).toEqual(['VENDEDOR Á', 'VENDEDOR B']);
    expect(JSON.stringify(lista)).not.toContain('Cliente inventado');
  });
  it('vendedor ve solo la suya', async () => {
    const lista = await (await pedir('/v1/cartera', 'ok-u-vde')).json();
    expect(lista.map((x) => x.vendorKey)).toEqual(['VENDEDOR Á']);
    expect(lecturas).not.toContain('cartera_vendor[vendorKey,snapshotAt,snapshotDate,counts]');
  });
  it.each(['u-viewer', 'u-sin-rol', 'u-vde-sin'])('%s: 403', async (uid) => {
    expect((await pedir('/v1/cartera', `ok-${uid}`)).status).toBe(403);
  });
});

describe('sesión, interruptor y errores', () => {
  it('sin token o con token vencido: 401 y ninguna lectura', async () => {
    expect((await pedir(A)).status).toBe(401);
    expect((await pedir(A, 'vencido')).status).toBe(401);
    expect(lecturas).toEqual([]);
  });

  it.each([[{}], [{ cartera_api_enabled: 'true' }], [undefined]])(
    'interruptor apagado o mal cargado (%j): 503 sin leer datos',
    async (flags) => {
      if (flags) docs['app_config/feature_flags'] = flags;
      else delete docs['app_config/feature_flags'];
      expect((await pedir(A, 'ok-u-admin')).status).toBe(503);
      expect(lecturas).toEqual(['app_config/feature_flags']);
    }
  );

  it('un error interno no cuenta detalles afuera ni datos de clientes en el registro', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    falla = Object.assign(new Error('detalle VENDEDOR Á'), { code: 14 });
    const r = await pedir(A, 'ok-u-admin');
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ error: 'interno' });
    expect(log.mock.calls).toEqual([
      ['api error', { ruta: '/v1/cartera/:vendedor', codigo: '14' }],
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/VENDEDOR|ok-u-admin/);
    log.mockRestore();
  });

  it('solo GET, y solo el origen de la app puede leer la respuesta', async () => {
    expect((await pedir(A, 'ok-u-admin', { method: 'POST' })).status).toBe(404);
    const conOrigen = (o) => fetch(base + A, { method: 'OPTIONS', headers: { Origin: o } });
    expect((await conOrigen(ORIGEN)).headers.get('access-control-allow-origin')).toBe(ORIGEN);
    expect((await conOrigen('https://otra.test')).headers.get('access-control-allow-origin')).toBe(
      null
    );
  });
});

it('una sesión revocada o de una cuenta deshabilitada no entra', async () => {
  const r = await pedir('/v1/cartera', 'revocada-admin');
  expect(r.status).toBe(401);
});
