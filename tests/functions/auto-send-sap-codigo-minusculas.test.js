// @ts-check
/**
 * SAP tiene algunos códigos con minúsculas ('GLF-Test26Blue') y distingue
 * mayúsculas: pedirle 'GLF-TEST26BLUE' da 404. La app guarda el pedido en
 * mayúsculas, así que el envío tiene que traducir al código real.
 */
import { describe, expect, it, vi } from 'vitest';
import { AUTO_SEND_RESULT, handleAutoSendSap } from '../../functions/core/auto-send-sap-core.js';
import { codigosConMinusculas } from '../../functions/core/stock-sku-lookup.js';

const EN_SAP = { 'GLF-Test26Blue': 150, NORMAL1: 50 };

function escenario(extraDeps = {}) {
  const pedido = {
    clientName: 'CLIENTE PRUEBA',
    clientCardCode: 'C_TEST',
    ownerVendor: 'VENDEDOR PRUEBA',
    stage: 'confirmed',
    lines: [
      { code: 'GLF-TEST26BLUE', qty: 8, state: 'confirmed' },
      { code: 'NORMAL1', qty: 2, state: 'confirmed' },
    ],
  };
  const store = { ...pedido };
  const ref = {
    get: async () => ({ exists: true, data: () => ({ ...store }) }),
    update: async (/** @type {any} */ p) => {
      for (const [k, v] of Object.entries(p)) {
        if (v && /** @type {any} */ (v).__delete) delete store[k];
        else store[k] = v;
      }
    },
  };
  /** @type {any[]} */
  const posts = [];
  const resp = (/** @type {number} */ status, /** @type {any} */ body) => ({
    ok: status < 400,
    status,
    headers: { get: () => 'B1SESSION=fake; path=/' },
    text: async () => JSON.stringify(body),
  });
  const fetch = vi.fn(async (/** @type {string} */ url, /** @type {any} */ init) => {
    if (url.endsWith('/Login')) return resp(200, { SessionId: 'fake' });
    if (/\/Items\?/.test(url)) {
      const pedidos = Array.from(decodeURIComponent(url).matchAll(/ItemCode eq '([^']+)'/g));
      return resp(200, {
        value: pedidos
          .map((m) => m[1])
          .filter((c) => Object.hasOwn(EN_SAP, c))
          .map((c) => ({
            ItemCode: c,
            ItemWarehouseInfoCollection: [
              { WarehouseCode: '11', InStock: EN_SAP[c], Committed: 0 },
            ],
          })),
      });
    }
    if (url.endsWith('/Quotations') && init?.method === 'POST') {
      posts.push(JSON.parse(init.body));
      return resp(201, { DocEntry: 1, DocNum: 2 });
    }
    return resp(200, { value: [] });
  });
  const deps = /** @type {any} */ ({
    fbDb: {
      collection: () => ({ doc: () => ref, add: async () => ({ id: 'x' }) }),
      doc: () => ref,
      runTransaction: async (/** @type {any} */ fn) =>
        fn({
          get: () => ref.get(),
          update: (/** @type {any} */ _r, /** @type {any} */ p) => ref.update(p),
        }),
    },
    FieldValue: { delete: () => ({ __delete: true }) },
    now: () => 1700000000000,
    genSessionId: () => 'sess-1',
    sl: {
      fetch,
      sapConfig: { url: 'https://sap.test', companyDB: 'DB', userName: 'u', password: 'p' },
      log: vi.fn(),
    },
    ...extraDeps,
  });
  return { pedido, deps, posts, store };
}

describe('codigosConMinusculas', () => {
  it('solo guarda los códigos que difieren de su versión en mayúsculas', () => {
    const m = codigosConMinusculas({ 'GLF-Test26Blue': true, NORMAL1: false });
    expect([...m]).toEqual([['GLF-TEST26BLUE', 'GLF-Test26Blue']]);
  });
  it('si SAP también tiene el código en mayúsculas, no traduce', () => {
    expect(codigosConMinusculas({ 'Ab-1': true, 'AB-1': true }).size).toBe(0);
    expect(codigosConMinusculas({ 'AB-1': true, 'Ab-1': true }).size).toBe(0);
  });
  it('tolera foto de stock ausente', () => {
    expect(codigosConMinusculas(null).size).toBe(0);
    expect(codigosConMinusculas(undefined).size).toBe(0);
  });
});

describe('envío automático con código en minúsculas', () => {
  it('manda a SAP el código como está en SAP y no pierde la línea', async () => {
    const e = escenario({
      loadSapItemCodes: async () => codigosConMinusculas({ 'GLF-Test26Blue': true, NORMAL1: true }),
    });
    const r = await handleAutoSendSap('p1', null, e.pedido, e.deps);
    expect(r.result).toBe(AUTO_SEND_RESULT.SENT_OK);
    expect(e.posts).toHaveLength(1);
    expect(
      e.posts[0].DocumentLines.map((/** @type {any} */ l) => [l.ItemCode, l.Quantity])
    ).toEqual([
      ['GLF-Test26Blue', 8],
      ['NORMAL1', 2],
    ]);
    // El pedido en la app no cambia de código.
    expect(e.store.lines[0].code).toBe('GLF-TEST26BLUE');
  });

  it('si no puede leer los códigos, sigue como antes en vez de cortarse', async () => {
    const e = escenario({
      loadSapItemCodes: async () => {
        throw new Error('sin lectura');
      },
    });
    const r = await handleAutoSendSap('p1', null, e.pedido, e.deps);
    expect(r.result).toBe(AUTO_SEND_RESULT.SENT_OK);
    expect(e.posts[0].DocumentLines.map((/** @type {any} */ l) => l.ItemCode)).toEqual(['NORMAL1']);
  });

  it('marca la línea si SAP no encuentra ni el código real', async () => {
    const e = escenario({
      loadSapItemCodes: async () => new Map([['GLF-TEST26BLUE', 'GLF-testOtro']]),
    });
    await handleAutoSendSap('p1', null, e.pedido, e.deps);
    expect(e.posts[0].DocumentLines.map((/** @type {any} */ l) => l.ItemCode)).toEqual(['NORMAL1']);
  });
});
