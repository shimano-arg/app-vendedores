// @ts-check
/**
 * Real Firestore emulator regression for the P0 shared balance.  Run with:
 * firebase emulators:exec --only firestore "node node_modules/vitest/vitest.mjs run tests/functions/p0-stock-reservation-ledger.emulator.test.js"
 */
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commitPedidoCore } from '../../functions/core/commit-pedido-core.js';
import { applyRepartoManualCore } from '../../functions/core/reparto-core.js';
import { reservationLedgerId } from '../../functions/core/stock-reservation-ledger-core.js';

const EMU = process.env.FIRESTORE_EMULATOR_HOST;
const REQUIRE = process.env.REQUIRE_EMULATOR === '1';
const emulatorAvailable = Boolean(EMU || REQUIRE);
const _require = createRequire(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../functions/package.json')
);

let app;
let db;

describe('P0 stock ledger: gating emulador', () => {
  it('declara si el emulador está disponible', () => {
    expect(typeof emulatorAvailable).toBe('boolean');
  });
});

if (emulatorAvailable)
  describe('P0 stock ledger: Firestore emulator real', () => {
    beforeAll(() => {
      const { initializeApp } = _require('firebase-admin/app');
      const { getFirestore } = _require('firebase-admin/firestore');
      app = initializeApp({ projectId: 'demo-p0-stock-ledger' }, `p0-stock-${Date.now()}`);
      db = getFirestore(app);
    });

    afterAll(async () => {
      if (app) {
        const { deleteApp } = _require('firebase-admin/app');
        await deleteApp(app);
      }
    });

    it('4 libres: Reparto 3 y Confirmar 3 concurrentes quedan acotados a 4 sin lectura de stock_snapshot_app', async () => {
      const suffix = String(Date.now());
      const sku = `P0-EMU-${suffix}`;
      const ingresoId = `ing-${suffix}`;
      const pedidoRepartoId = `ped-reparto-${suffix}`;
      const now = new Date();
      await db.doc('app_config/stock_snapshot').set({
        source: 'cf-scheduled',
        stockSnapshotComplete: true,
        warehouseBreakdownComplete: true,
        updatedAt: now,
        warehouseBreakdown: { [sku]: { 11: 4, 12: 0 } },
      });
      await db.doc('app_config/stock_reservation_ledger_control').set({ enabled: true });
      await db.doc(`stock_reservation_ledger/${reservationLedgerId(sku, 11)}`).set({
        active: true,
        complete: true,
        sku,
        warehouse: 11,
        reservedApp: 0,
        sapDeductedApp: 0,
      });
      await db.doc(`ingresos_reparto/${ingresoId}`).set({
        sku,
        qtyIngresada: 4,
        status: 'pending',
        clientesBO: [{ pedidoId: pedidoRepartoId, lineIndex: 0, qtyBackorder: 3 }],
        clientesCount: 1,
      });
      await db.doc(`pedidos/${pedidoRepartoId}`).set({
        closedAt: null,
        clientCardCode: 'C-REPARTO',
        lines: [{ code: sku, state: 'BO', qty: 3, qtyOpen: 3 }],
      });

      const deps = { fbDb: db, now: () => now, log: () => {} };
      const [reparto, confirmacion] = await Promise.all([
        applyRepartoManualCore(deps, {
          ingresoId,
          assignments: [{ pedidoId: pedidoRepartoId, lineIndex: 0, qtyAsignada: 3 }],
          eliminations: [],
        }),
        commitPedidoCore(deps, {
          draftId: `draft-${suffix}`,
          cardCode: 'C-CONFIRMAR',
          origen: 'manual',
          lines: [{ sku, cantidad: 3, precio: 1 }],
          clientVersion: 'p0-emulator',
          autoAcceptStockChange: true,
        }),
      ]);

      expect(reparto.ok).toBe(true);
      expect(confirmacion.ok).toBe(true);
      const ledger = (
        await db.doc(`stock_reservation_ledger/${reservationLedgerId(sku, 11)}`).get()
      ).data();
      expect(ledger.reservedApp).toBeLessThanOrEqual(4);
      expect(ledger.reservedApp).toBe(4);
      const confirmed = confirmacion.lines.reduce((sum, line) => sum + (line.qtyConfirmed || 0), 0);
      expect(confirmed).toBe(1);
    }, 15_000);
  });
