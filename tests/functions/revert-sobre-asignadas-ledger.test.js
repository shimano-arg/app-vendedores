// @ts-check
import { describe, expect, it } from 'vitest';
import { revertSobreAsignadas } from '../../functions/core/reparto-core.js';
import { reservationLedgerId } from '../../functions/core/stock-reservation-ledger-core.js';

const NOW = new Date('2026-12-03T12:00:00.000Z');

function makeDb({ withLedger = true } = {}) {
  const state = {
    pedidos: {
      P1: {
        closedAt: null,
        clientCardCode: 'C1',
        lines: [{ code: 'SKU-R', state: 'ASIG', qty: 6, qtyOpen: 6, asigReserva: true }],
      },
    },
    app_config: { stock_reservation_ledger_control: { enabled: true } },
    stock_reservation_ledger: {},
  };
  if (withLedger) {
    state.stock_reservation_ledger[reservationLedgerId('SKU-R', 11)] = {
      active: true,
      complete: true,
      sku: 'SKU-R',
      warehouse: 11,
      reservedApp: 6,
      sapDeductedApp: 0,
    };
  }
  const ref = (collection, id) => ({
    id,
    async get() {
      const data = state[collection] && state[collection][id];
      return { exists: !!data, data: () => structuredClone(data) };
    },
    async update(patch) {
      state[collection][id] = { ...state[collection][id], ...structuredClone(patch) };
    },
  });
  const fbDb = {
    collection(collection) {
      return {
        doc: (id) => ref(collection, id),
        where() {
          return {
            async get() {
              const docs = Object.entries(state.pedidos).map(([id, data]) => ({
                id,
                data: () => structuredClone(data),
              }));
              return { forEach: (cb) => docs.forEach(cb), docs };
            },
          };
        },
      };
    },
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        get: (r) => r.get(),
        update: (r, patch) => writes.push(() => r.update(patch)),
      };
      const result = await fn(tx);
      for (const write of writes) await write();
      return result;
    },
  };
  return { fbDb, state };
}

function snapshot() {
  return {
    source: 'SAP',
    stockSnapshotComplete: true,
    warehouseBreakdownComplete: true,
    updatedAt: NOW.toISOString(),
    warehouseBreakdown: JSON.stringify({ 'SKU-R': { 11: 2 } }),
  };
}

describe('revertSobreAsignadas — ledger release', () => {
  it('libera el excedente junto con el recorte del pedido', async () => {
    const db = makeDb();
    const r = await revertSobreAsignadas(
      { fbDb: db.fbDb, now: () => NOW, log: () => {} },
      snapshot(),
      { apply: true }
    );
    expect(r.errors).toEqual([]);
    expect(db.state.pedidos.P1.lines[0].qtyOpen).toBe(2);
    expect(db.state.stock_reservation_ledger[reservationLedgerId('SKU-R', 11)].reservedApp).toBe(2);
  });

  it('con ledger activo sin fila no escribe una baja parcial', async () => {
    const db = makeDb({ withLedger: false });
    const before = structuredClone(db.state.pedidos.P1);
    const r = await revertSobreAsignadas(
      { fbDb: db.fbDb, now: () => NOW, log: () => {} },
      snapshot(),
      { apply: true }
    );
    expect(r.errors.join(' ')).toMatch(/No hay saldo inicializado/);
    expect(db.state.pedidos.P1).toEqual(before);
  });
});
