// @ts-check
/**
 * Un mismo producto repartido en varios renglones del MISMO pedido no puede
 * confirmar más unidades que el stock libre.
 *
 * El navegador parte "10 con 3 libres" en 3 + 7 y manda los dos renglones. El
 * servidor volvía a partir cada uno contra el stock completo: 3 + 3 + 4 BO.
 */
import { describe, expect, it } from 'vitest';
import { commitPedidoCore } from '../../functions/core/commit-pedido-core.js';

function makeMockDb(fixture) {
  const state = fixture || {};
  const makeDoc = (col, id) => ({
    async get() {
      const d = state[col]?.[id];
      return { exists: !!d, data: () => d || null };
    },
    async set(data) {
      state[col] ||= {};
      state[col][id] = { ...(state[col][id] || {}), ...data };
    },
    async update(data) {
      state[col] ||= {};
      state[col][id] = { ...(state[col][id] || {}), ...data };
    },
    async delete() {
      if (state[col]) delete state[col][id];
    },
  });
  const makeCol = (col, filters = []) => ({
    where(f, op, v) {
      return makeCol(col, [...filters, { f, op, v }]);
    },
    limit() {
      return this;
    },
    doc(id) {
      return makeDoc(col, id || 'auto_' + Math.random().toString(36).slice(2, 10));
    },
    add(d) {
      const id = 'auto_' + Math.random().toString(36).slice(2, 10);
      state[col] ||= {};
      state[col][id] = d;
      return Promise.resolve({ id });
    },
    async get() {
      const colData = state[col] || {};
      let docs = Object.entries(colData).map(([id, data]) => ({
        id,
        data: () => data,
        exists: true,
      }));
      for (const f of filters) {
        docs = docs.filter((d) => {
          const v = d.data()[f.f];
          if (f.op === '==') return v === f.v;
          if (f.op === 'in') return Array.isArray(f.v) && f.v.includes(v);
          return true;
        });
      }
      return {
        empty: docs.length === 0,
        docs,
        forEach: (fn) => docs.forEach(fn),
      };
    },
  });
  return {
    fbDb: {
      collection: (c) => makeCol(c),
      doc(path) {
        const [c, id] = path.split('/');
        return makeDoc(c, id);
      },
      async runTransaction(fn) {
        const tx = {
          async get(ref) {
            return ref.get();
          },
          set(ref, data) {
            return ref.set(data);
          },
          update(ref, data) {
            return ref.update(data);
          },
          delete(ref) {
            return ref.delete();
          },
        };
        return fn(tx);
      },
    },
    _state: state,
  };
}

const nowRef = new Date('2026-10-23T20:27:00Z');

function makeState(sku, fisico) {
  return {
    app_config: {
      stock_snapshot: {
        updatedAt: { toMillis: () => nowRef.getTime() - 60_000 },
        warehouseBreakdown: { [sku]: { 11: fisico } },
      },
    },
    pedidos: {},
    stock_snapshot: {},
    ingresos_reparto: {},
    revision_waitlist: {},
  };
}

async function confirmar(
  fisico,
  lines,
  { libre = fisico, pedidos = {}, utilizablePara = libre } = {}
) {
  const state = makeState('SKU-A', fisico);
  state.pedidos = pedidos;
  const { fbDb, _state } = makeMockDb(state);
  const r = await commitPedidoCore(
    { fbDb, now: () => nowRef },
    {
      draftId: 'd1',
      cardCode: 'C001',
      origen: 'manual',
      lines: lines.map((l) => ({ sku: 'SKU-A', precio: 100, ...l })),
      clientVersion: 'v-test',
      clientStock: { 'SKU-A': { fisicoDep11: fisico, libre, utilizablePara } },
    }
  );
  expect(r.ok, JSON.stringify(r)).toBe(true);
  const guardadas = Object.entries(_state.pedidos).find(([id]) => id !== 'ped_origen')[1].lines;
  const suma = (st) => guardadas.filter((l) => l.state === st).reduce((a, l) => a + l.qty, 0);
  return { confirmed: suma('confirmed'), bo: suma('BO') };
}

describe('mismo producto en varios renglones del pedido', () => {
  it.each([
    ['10 pedidas con 3 libres (3 + 7)', 3, [3, 7], 3, 7],
    ['3 pedidas con 1 libre (1 + 2)', 1, [1, 2], 1, 2],
    ['50 pedidas con 45 libres (45 + 5)', 45, [45, 5], 45, 5],
    ['renglón repetido con stock para los dos', 20, [5, 5], 10, 0],
    ['renglón repetido con stock parcial', 8, [5, 5], 8, 2],
    ['sin stock', 0, [4, 6], 0, 10],
    ['un solo renglón, como siempre', 6, [7], 6, 1],
  ])('%s', async (_n, libre, qtys, confirmed, bo) => {
    const r = await confirmar(
      libre,
      qtys.map((cantidad) => ({ cantidad }))
    );
    expect(r).toEqual({ confirmed, bo });
  });

  // 8 físicas: 5 asignadas a este cliente + 3 libres.
  const asignado = {
    cantidad: 5,
    origenLinea: 'stock-asignado',
    asigRefs: [{ pedidoId: 'ped_origen', lineIndex: 0, qtyAsignada: 5, sku: 'SKU-A' }],
  };
  it.each([
    ['primero lo asignado', [asignado, { cantidad: 5 }]],
    ['primero lo común', [{ cantidad: 5 }, asignado]],
  ])('stock asignado y común en el mismo pedido: %s', async (_n, lines) => {
    const pedidos = {
      ped_origen: {
        closedAt: null,
        clientCardCode: 'C001',
        stage: 'confirmed',
        lines: [
          {
            code: 'SKU-A',
            qty: 5,
            qtyOpen: 5,
            state: 'ASIG',
            asigAt: nowRef.toISOString(),
          },
        ],
      },
    };
    const r = await confirmar(8, lines, {
      libre: 3,
      pedidos,
      utilizablePara: 8,
    });
    expect(r).toEqual({ confirmed: 8, bo: 2 });
  });
});
