// @ts-check
/**
 * P0 regression: the shared Firestore ledger, not stock_snapshot_app's async
 * aggregate, serializes Reparto and Confirmar Pedido.
 *
 * This is a deterministic Firestore-emulator model.  It serializes a
 * transaction on the same ledger document exactly as Firestore retries a
 * conflicting read/write transaction.  It uses no production credential.
 */
import { describe, expect, it } from 'vitest';
import {
  applyReservationLedgerDeltas,
  buildReservationLedgerReadOnlyReport,
  readReservationLedgerInTransaction,
  reservationLedgerId,
} from '../../functions/core/stock-reservation-ledger-core.js';

const NOW = new Date('2026-12-03T12:00:00.000Z');
const SKU = 'SKU-P0';

function makeDb({
  physical11 = 4,
  physical12 = 0,
  reserved11 = 0,
  reserved12 = 0,
  deducted11 = 0,
} = {}) {
  const state = {
    app_config: {
      stock_reservation_ledger_control: { enabled: true, maxSnapshotAgeMs: 30 * 60 * 1000 },
    },
    stock_reservation_ledger: {
      [reservationLedgerId(SKU, 11)]: {
        active: true,
        complete: true,
        sku: SKU,
        warehouse: 11,
        reservedApp: reserved11,
        sapDeductedApp: deducted11,
      },
      [reservationLedgerId(SKU, 12)]: {
        active: true,
        complete: true,
        sku: SKU,
        warehouse: 12,
        reservedApp: reserved12,
        sapDeductedApp: 0,
      },
    },
  };
  let lock = Promise.resolve();
  const doc = (collection, id) => ({
    id,
    collection,
    async get() {
      const data = state[collection] && state[collection][id];
      return { exists: !!data, data: () => data && structuredClone(data) };
    },
    async update(patch) {
      state[collection][id] = { ...state[collection][id], ...structuredClone(patch) };
    },
  });
  return {
    state,
    physical11,
    physical12,
    fbDb: {
      collection(collection) {
        return { doc: (id) => doc(collection, id) };
      },
      async runTransaction(callback) {
        const previous = lock;
        /** @type {() => void} */ let unlock = () => {};
        lock = new Promise((resolve) => {
          unlock = resolve;
        });
        await previous;
        try {
          const tx = {
            get: (ref) => ref.get(),
            update: (ref, patch) => ref.update(patch),
          };
          return await callback(tx);
        } finally {
          unlock();
        }
      },
    },
  };
}

async function reserve(db, mutation, deltas, overrides = {}) {
  return db.fbDb.runTransaction(async (tx) => {
    const sourceByKey = new Map([
      [
        `${SKU}|11`,
        {
          sapNetAvailable: overrides.physical11 ?? db.physical11,
          snapshotUpdatedAt: overrides.updatedAt ?? NOW,
          source: 'SAP',
          complete: overrides.complete11 ?? true,
        },
      ],
      [
        `${SKU}|12`,
        {
          sapNetAvailable: overrides.physical12 ?? db.physical12,
          snapshotUpdatedAt: overrides.updatedAt ?? NOW,
          source: 'SAP',
          complete: overrides.complete12 ?? true,
        },
      ],
    ]);
    const context = await readReservationLedgerInTransaction({
      tx,
      fbDb: db.fbDb,
      deltas,
      sourceByKey,
      nowMs: NOW.getTime(),
    });
    applyReservationLedgerDeltas({
      tx,
      context,
      deltas,
      sourceByKey,
      nowIso: NOW.toISOString(),
      mutation,
    });
  });
}

describe('P0 stock reservation ledger', () => {
  it('emulator model: 4 libres, Reparto 3 y Confirmar Pedido 3 concurrentes nunca comprometen más de 4', async () => {
    const db = makeDb({ physical11: 4 });
    const results = await Promise.allSettled([
      reserve(db, 'applyRepartoManualCore', [{ sku: SKU, warehouse: 11, delta: 3 }]),
      reserve(db, 'commitPedidoCore', [{ sku: SKU, warehouse: 11, delta: 3 }]),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(db.state.stock_reservation_ledger[reservationLedgerId(SKU, 11)].reservedApp).toBe(3);
  });

  it('agrupa varias líneas del mismo SKU y no duplica un reintento sin delta', async () => {
    const db = makeDb({ physical11: 4 });
    await reserve(db, 'commitPedidoCore', [
      { sku: SKU, warehouse: 11, delta: 2 },
      { sku: SKU, warehouse: 11, delta: 2 },
    ]);
    await reserve(db, 'commitPedidoCore:idempotent-hit', []);
    expect(db.state.stock_reservation_ledger[reservationLedgerId(SKU, 11)].reservedApp).toBe(4);
  });

  it('no cuenta dos veces una orden ya descontada por SAP y libera/revierte de forma atómica', async () => {
    const db = makeDb({ physical11: 4, reserved11: 3, deducted11: 3 });
    await reserve(db, 'commitPedidoCore', [{ sku: SKU, warehouse: 11, delta: 4 }]);
    expect(db.state.stock_reservation_ledger[reservationLedgerId(SKU, 11)].reservedApp).toBe(7);
    await reserve(db, 'releaseAsigCore/expireAsigLinesTTL', [
      { sku: SKU, warehouse: 11, delta: -2 },
    ]);
    expect(db.state.stock_reservation_ledger[reservationLedgerId(SKU, 11)].reservedApp).toBe(5);
  });

  it('ASIG a confirmado (CPST) mantiene el saldo: libera y reserva en la misma transacción', async () => {
    const db = makeDb({ physical11: 4, reserved11: 3 });
    await reserve(db, 'commitPedidoCore:cpst', [
      { sku: SKU, warehouse: 11, delta: 3 },
      { sku: SKU, warehouse: 11, delta: -3 },
    ]);
    expect(db.state.stock_reservation_ledger[reservationLedgerId(SKU, 11)].reservedApp).toBe(3);
  });

  it('separa físico 11 de tránsito 12', async () => {
    const db = makeDb({ physical11: 0, physical12: 3 });
    await expect(
      reserve(db, 'applyRepartoManualCore', [{ sku: SKU, warehouse: 11, delta: 1 }])
    ).rejects.toMatchObject({
      _errorCode: 'STOCK_RESERVATION_EXCEEDED',
    });
    await reserve(db, 'applyRepartoManualCore:transito', [{ sku: SKU, warehouse: 12, delta: 3 }]);
    expect(db.state.stock_reservation_ledger[reservationLedgerId(SKU, 12)].reservedApp).toBe(3);
  });

  it('rechaza snapshot ausente o vencido; no interpreta reservas como cero', async () => {
    const db = makeDb({ physical11: 4 });
    await expect(
      reserve(db, 'commitPedidoCore', [{ sku: SKU, warehouse: 11, delta: 1 }], {
        complete11: false,
      })
    ).rejects.toMatchObject({ _errorCode: 'STOCK_RESERVATION_UNVERIFIABLE' });
    await expect(
      reserve(db, 'commitPedidoCore', [{ sku: SKU, warehouse: 11, delta: 1 }], {
        updatedAt: new Date(NOW.getTime() - 31 * 60 * 1000),
      })
    ).rejects.toMatchObject({ _errorCode: 'STOCK_RESERVATION_UNVERIFIABLE' });
  });

  it('reporte de limpieza sin snapshot válido marca sin evidencia y no propone bajas', () => {
    const report = buildReservationLedgerReadOnlyReport({
      snapshot: { warehouseBreakdown: '{}' },
      rows: [
        {
          pedidoId: '1047',
          lineId: 0,
          sku: SKU,
          warehouse: 11,
          unidadesAsignadas: 3,
        },
      ],
    });
    expect(report[0]).toMatchObject({
      pedido: '1047',
      classification: 'sin_evidencia',
      excedenteConfirmado: null,
      action: 'ninguna (solo lectura)',
    });
  });
});
