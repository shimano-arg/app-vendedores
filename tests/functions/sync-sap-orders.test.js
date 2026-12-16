import { beforeEach, describe, expect, it, vi } from 'vitest';
import { syncSapOrders } from '../../functions/core/sync-sap-orders-core.js';

// ---- Fake Firestore -------------------------------------------------------

/**
 * Mock que soporta el chain:
 *   fbDb.collection('pedidos').where('closedAt','==',null).orderBy(...).limit(N).get()
 *   fbDb.doc('pedidos/{id}').update({...})
 */
function makeFakeFbDb(pedidos) {
  const store = new Map(pedidos.map((p) => [p.id, p.data]));
  const writes = [];
  return {
    _store: store,
    _writes: writes,
    doc(path) {
      return {
        async update(data) {
          const parts = path.split('/');
          if (parts[0] !== 'pedidos') throw new Error('update path no soportado: ' + path);
          const id = parts[1];
          const existing = store.get(id);
          if (!existing) throw new Error('doc no existe: ' + id);
          // Simular dot-notation update: acumular merges de sub-fields en un
          // solo patch[top] para no perder updates si vienen 2+ dot-notation
          // al mismo top-level (ej: transferidoSAP.orderDocEntry + transferidoSAP.orderSyncedAt).
          const patch = {};
          for (const [k, v] of Object.entries(data)) {
            if (k.includes('.')) {
              const [top, sub] = k.split('.', 2);
              if (!patch[top]) patch[top] = { ...(existing[top] || {}) };
              patch[top][sub] = v;
            } else {
              patch[k] = v;
            }
          }
          store.set(id, { ...existing, ...patch });
          writes.push({ path, data });
        },
      };
    },
    collection(name) {
      if (name !== 'pedidos')
        return {
          where: () => ({
            orderBy: () => ({ limit: () => ({ get: async () => ({ forEach: () => {} }) }) }),
          }),
        };
      // Simplificamos: ignoramos el filtro exacto y devolvemos todos los pedidos
      // (los tests controlan el input). listPendingPedidos filtra client-side
      // por transferidoSAP.docEntry + !orderDocEntry.
      const chain = {
        where() {
          return chain;
        },
        orderBy() {
          return chain;
        },
        limit() {
          return chain;
        },
        async get() {
          const docs = Array.from(store.entries()).map(([id, data]) => ({
            id,
            data: () => data,
          }));
          return {
            forEach(cb) {
              docs.forEach(cb);
            },
          };
        },
      };
      return chain;
    },
  };
}

// ---- Fake SAP fetch -------------------------------------------------------

function makeSlFetch(scenarios) {
  return vi.fn(async (url, _init) => {
    if (url.endsWith('/b1s/v1/Login')) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'B1SESSION=x; path=/, ROUTEID=.n1; path=/' },
        text: async () => JSON.stringify({ SessionId: 'x' }),
      };
    }
    if (url.endsWith('/b1s/v1/Logout')) {
      return { ok: true, status: 204, headers: { get: () => null }, text: async () => '' };
    }
    // v1102: NumAtCard targeted lookup.
    // GET /b1s/v1/Orders?$filter=NumAtCard eq 'pedidoId'&$select=DocEntry,DocNum
    // Devuelve la SO cuyo NumAtCard matchea el pedidoId (heredado en la
    // conversión SQ → SO).
    if (/\/b1s\/v1\/Orders\?/.test(url)) {
      if (scenarios.ordersThrow) throw new Error('orders network error');
      if (scenarios.ordersStatus && scenarios.ordersStatus !== 200) {
        return {
          ok: false,
          status: scenarios.ordersStatus,
          headers: { get: () => null },
          text: async () => '',
        };
      }
      // Extraer pedidoId del filter URL. Formato esperado:
      // ...?$filter=NumAtCard%20eq%20'p1'&$select=...
      const decoded = decodeURIComponent(url);
      const pedidoIds = [...decoded.matchAll(/NumAtCard\s+eq\s+'([^']+)'/g)].map((m) => m[1]);
      // scenarios.mapping = { pedidoId -> { docEntry, docNum } | number }
      const mapping = scenarios.mapping || {};
      /** @type {Array<any>} */
      const orders = [];
      for (const pedidoId of pedidoIds) {
        if (!Object.hasOwn(mapping, pedidoId)) continue;
        for (const so of [mapping[pedidoId]].flat()) {
          const isObj = so && typeof so === 'object';
          const docEntry = Number(isObj ? so.docEntry : so);
          const docNum = isObj ? Number(so.docNum) : docEntry;
          if (orders.length < 20) {
            orders.push({ DocEntry: docEntry, DocNum: docNum, NumAtCard: pedidoId });
          }
        }
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify({ value: orders }),
      };
    }
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{}' };
  });
}

const baseSlConfig = { url: 'https://sap.test', companyDB: 'DB', userName: 'u', password: 'p' };

function makeDeps({ pedidos = [], scenarios = {}, batchSize } = {}) {
  const fbDb = makeFakeFbDb(pedidos);
  const fetch = makeSlFetch(scenarios);
  return {
    fbDb,
    fetch,
    sapConfig: baseSlConfig,
    sl: { fetch, sapConfig: baseSlConfig, log: vi.fn() },
    log: vi.fn(),
    batchSize,
  };
}

// ---- Tests ----------------------------------------------------------------

describe('syncSapOrders', () => {
  it('sin pedidos pendientes: checked=0, no SAP call', async () => {
    const deps = makeDeps({ pedidos: [] });
    const r = await syncSapOrders(deps);
    expect(r).toEqual({ checked: 0, hits: 0, misses: 0, errors: 0 });
    // sin pending, no hace ni siquiera login a SAP.
    expect(deps.sl.fetch).not.toHaveBeenCalled();
  });

  it('un pedido con SQ sin orderDocNum -> SAP devuelve hit -> update aplicado', async () => {
    const deps = makeDeps({
      pedidos: [
        {
          id: 'p1',
          data: {
            closedAt: null,
            transferidoSAP: { docEntry: 100, docNum: 555 },
          },
        },
      ],
      scenarios: { mapping: { p1: { docEntry: 37210, docNum: 220 } } },
    });
    const r = await syncSapOrders(deps);
    expect(r).toEqual({ checked: 1, hits: 1, misses: 0, errors: 0 });
    const updated = deps.fbDb._store.get('p1');
    expect(updated.transferidoSAP.orderDocEntry).toBe(37210);
    expect(updated.transferidoSAP.orderDocNum).toBe(220);
    expect(updated.transferidoSAP.orderSyncedAt).toBeTruthy();
    // Preserva campos previos.
    expect(updated.transferidoSAP.docEntry).toBe(100);
    expect(updated.transferidoSAP.docNum).toBe(555);
  });

  it('v1054 backfill: pedido con orderDocEntry pero sin orderDocNum -> re-procesa', async () => {
    const deps = makeDeps({
      pedidos: [
        {
          id: 'p1',
          data: {
            closedAt: null,
            transferidoSAP: { docEntry: 100, docNum: 555, orderDocEntry: 37210 },
          },
        },
      ],
      scenarios: { mapping: { p1: { docEntry: 37210, docNum: 220 } } },
    });
    const r = await syncSapOrders(deps);
    expect(r).toEqual({ checked: 1, hits: 1, misses: 0, errors: 0 });
    const updated = deps.fbDb._store.get('p1');
    expect(updated.transferidoSAP.orderDocNum).toBe(220);
    expect(updated.transferidoSAP.orderDocEntry).toBe(37210);
  });

  it('SO enumerate devuelve vacio -> miss, no update', async () => {
    const deps = makeDeps({
      pedidos: [{ id: 'p1', data: { closedAt: null, transferidoSAP: { docEntry: 100 } } }],
      scenarios: { mapping: {} },
    });
    const r = await syncSapOrders(deps);
    expect(r).toEqual({ checked: 1, hits: 0, misses: 1, errors: 0 });
    const p = deps.fbDb._store.get('p1');
    expect(p.transferidoSAP.orderDocEntry).toBeUndefined();
  });

  it('pedido con orderDocNum ya seteado: se skip del batch', async () => {
    const deps = makeDeps({
      pedidos: [
        {
          id: 'p1',
          data: {
            closedAt: null,
            transferidoSAP: { docEntry: 100, orderDocEntry: 999, orderDocNum: 220 },
          },
        },
      ],
    });
    const r = await syncSapOrders(deps);
    expect(r).toEqual({ checked: 0, hits: 0, misses: 0, errors: 0 });
  });

  it('pedido sin transferidoSAP.docEntry: se skip', async () => {
    const deps = makeDeps({
      pedidos: [
        { id: 'p1', data: { closedAt: null, transferidoSAP: { docNum: 555 } } }, // sin docEntry
      ],
    });
    const r = await syncSapOrders(deps);
    expect(r).toEqual({ checked: 0, hits: 0, misses: 0, errors: 0 });
  });

  it('GET /Orders throw -> cada pedido cuenta como error, no bubblea', async () => {
    const deps = makeDeps({
      pedidos: [
        { id: 'p1', data: { closedAt: null, transferidoSAP: { docEntry: 100 } } },
        { id: 'p2', data: { closedAt: null, transferidoSAP: { docEntry: 200 } } },
      ],
      scenarios: { ordersThrow: true },
    });
    // v1102: nuevo approach targeted por pedido. Un GET fallido no bubblea —
    // se cuenta como error y sigue el siguiente. Más resiliente que el
    // scan bulk previo.
    const r = await syncSapOrders(deps);
    expect(r).toEqual({ checked: 2, hits: 0, misses: 0, errors: 2 });
  });

  it('GET /Orders status 500 -> errors = pending.length, no updates', async () => {
    const deps = makeDeps({
      pedidos: [{ id: 'p1', data: { closedAt: null, transferidoSAP: { docEntry: 100 } } }],
      scenarios: { ordersStatus: 500 },
    });
    const r = await syncSapOrders(deps);
    expect(r).toEqual({ checked: 1, hits: 0, misses: 0, errors: 1 });
    expect(deps.fbDb._store.get('p1').transferidoSAP.orderDocEntry).toBeUndefined();
  });

  it('mapping por pedidoId aisla cada pedido (NumAtCard targeted)', async () => {
    const deps = makeDeps({
      pedidos: [{ id: 'p1', data: { closedAt: null, transferidoSAP: { docEntry: 100 } } }],
      scenarios: {
        mapping: { p1: 555, unrelatedPedido: 999 },
      },
    });
    const r = await syncSapOrders(deps);
    expect(r).toEqual({ checked: 1, hits: 1, misses: 0, errors: 0 });
    expect(deps.fbDb._store.get('p1').transferidoSAP.orderDocEntry).toBe(555);
  });

  it('batchSize limita el numero de pedidos procesados', async () => {
    const pedidos = [];
    const mapping = {};
    for (let i = 1; i <= 5; i++) {
      pedidos.push({
        id: 'p' + i,
        data: { closedAt: null, transferidoSAP: { docEntry: 100 + i } },
      });
      mapping['p' + i] = 900 + i;
    }
    const deps = makeDeps({ pedidos, scenarios: { mapping }, batchSize: 3 });
    const r = await syncSapOrders(deps);
    expect(r.checked).toBe(3);
    expect(r.hits).toBe(3);
  });

  it('agrupa de a 15 pedidos por consulta y toma la orden más nueva', async () => {
    const pedidos = Array.from({ length: 31 }, (_, i) => ({
      id: `p${i}`,
      data: { closedAt: null, transferidoSAP: { docEntry: 100 + i } },
    }));
    const deps = makeDeps({ pedidos, scenarios: { mapping: { p3: [900, 950, 920], p30: 1000 } } });
    const r = await syncSapOrders(deps);
    expect(r).toEqual({ checked: 31, hits: 2, misses: 29, errors: 0 });
    expect(deps.fbDb._store.get('p3').transferidoSAP.orderDocEntry).toBe(950);
    const consultas = deps.fetch.mock.calls.filter(([u]) => u.includes('/Orders?'));
    expect(consultas).toHaveLength(3);
  });

  it('si la página vuelve llena consulta de a uno, sin perder órdenes', async () => {
    const pedidos = ['p1', 'p2'].map((id, i) => ({
      id,
      data: { closedAt: null, transferidoSAP: { docEntry: 100 + i } },
    }));
    const muchas = Array.from({ length: 20 }, (_, i) => 500 + i);
    const deps = makeDeps({ pedidos, scenarios: { mapping: { p1: muchas, p2: 800 } } });
    await syncSapOrders(deps);
    expect(deps.fbDb._store.get('p2').transferidoSAP.orderDocEntry).toBe(800);
  });

  it('llama sapLogin y sapLogout una sola vez (session reuse)', async () => {
    const deps = makeDeps({
      pedidos: [
        { id: 'p1', data: { closedAt: null, transferidoSAP: { docEntry: 100 } } },
        { id: 'p2', data: { closedAt: null, transferidoSAP: { docEntry: 200 } } },
      ],
      scenarios: { mapping: { p1: 900, p2: 901 } },
    });
    await syncSapOrders(deps);
    const calls = deps.sl.fetch.mock.calls;
    const loginCalls = calls.filter(([url]) => url.endsWith('/b1s/v1/Login'));
    const logoutCalls = calls.filter(([url]) => url.endsWith('/b1s/v1/Logout'));
    expect(loginCalls).toHaveLength(1);
    expect(logoutCalls).toHaveLength(1);
  });
});
