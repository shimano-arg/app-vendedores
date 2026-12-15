// @ts-check
/**
 * SAP tiene productos con minúsculas en el código y el snapshot de stock guarda
 * la clave tal cual. El servidor busca en mayúsculas: sin el fix leía stock 0,
 * rechazaba el reparto y mandaba los pedidos nuevos a backorder.
 */
import { describe, expect, it } from 'vitest';
import { autoConfirmPendingPedidos } from '../../functions/core/auto-confirm-pending-core.js';
import { commitPedidoCore } from '../../functions/core/commit-pedido-core.js';
import { fetchStockLiveCore } from '../../functions/core/fetch-stock-live-core.js';
import {
  applyRepartoManualCore,
  reconcileRepartosFaltantes,
  revertSobreAsignadas,
} from '../../functions/core/reparto-core.js';
import { scanDep12ToDep11Transitions } from '../../functions/core/reparto-transito-core.js';
import { whsDeSku } from '../../functions/core/stock-sku-lookup.js';

const NOW = new Date('2026-12-15T15:00:00Z');
const SKU = 'SKU-26Blue';

/** Firestore mínimo en memoria. @param {any} state */
function makeDb(state) {
  let n = 0;
  const doc = (/** @type {string} */ c, /** @type {string} */ id) => ({
    id,
    async get() {
      const d = state[c]?.[id];
      return { id, exists: !!d, data: () => d, ref: doc(c, id) };
    },
    async set(/** @type {any} */ d) {
      state[c] = state[c] || {};
      state[c][id] = { ...(state[c][id] || {}), ...d };
    },
    async update(/** @type {any} */ d) {
      state[c] = state[c] || {};
      state[c][id] = { ...(state[c][id] || {}), ...d };
    },
    async delete() {
      delete state[c][id];
    },
  });
  const col = (/** @type {string} */ c, /** @type {any[]} */ fs = []) => ({
    where: (/** @type {string} */ f, /** @type {string} */ op, /** @type {any} */ v) =>
      col(c, [...fs, { f, op, v }]),
    limit: () => col(c, fs),
    orderBy: () => col(c, fs),
    doc: (/** @type {string} */ id) => doc(c, id || `auto${++n}`),
    async add(/** @type {any} */ d) {
      const id = `auto${++n}`;
      await doc(c, id).set(d);
      return { id };
    },
    async get() {
      const docs = Object.entries(state[c] || {})
        .filter(([, d]) =>
          fs.every(({ f, op, v }) => {
            const x = /** @type {any} */ (d)[f] ?? null;
            return op === 'in' ? v.includes(x) : op === '==' ? x === v : true;
          })
        )
        .map(([id, d]) => ({ id, exists: true, data: () => d, ref: doc(c, id) }));
      return {
        docs,
        size: docs.length,
        empty: !docs.length,
        forEach: (/** @type {any} */ cb) => docs.forEach(cb),
      };
    },
  });
  const ops = {
    get: (/** @type {any} */ r) => r.get(),
    set: (/** @type {any} */ r, /** @type {any} */ d) => r.set(d),
    update: (/** @type {any} */ r, /** @type {any} */ d) => r.update(d),
    delete: (/** @type {any} */ r) => r.delete(),
    commit: async () => {},
  };
  return /** @type {any} */ ({
    collection: (/** @type {string} */ c) => col(c),
    doc: (/** @type {string} */ p) => doc(p.split('/')[0], p.split('/')[1]),
    runTransaction: (/** @type {any} */ f) => f(ops),
    batch: () => ops,
  });
}

const snapshot = (/** @type {any} */ whs) => ({
  warehouseBreakdown: JSON.stringify({ OTRO: { 11: 1 }, [SKU]: whs }),
  updatedAt: { toMillis: () => NOW.getTime() - 60_000 },
  source: 'SAP',
  stockSnapshotComplete: true,
  warehouseBreakdownComplete: true,
});
const pedido = (/** @type {any} */ line, extra = {}) => ({
  closedAt: null,
  stage: 'confirmed',
  clientName: 'Cliente Prueba',
  clientCardCode: 'C1',
  createdAt: '2026-12-01T10:00:00Z',
  lines: [{ code: SKU, qty: 8, qtyOpen: 8, ...line }],
  ...extra,
});

describe('whsDeSku', () => {
  it('encuentra el SKU sin importar mayúsculas; la clave exacta en mayúsculas gana', () => {
    expect(whsDeSku({ [SKU]: { 11: 150 } }, 'SKU-26BLUE')).toEqual({ 11: 150 });
    expect(whsDeSku({ [SKU]: { 11: 1 }, 'SKU-26BLUE': { 11: 2 } }, SKU)).toEqual({ 11: 2 });
    expect(whsDeSku({ A: { 11: 1 } }, 'B')).toBeNull();
    expect(whsDeSku(null, 'A')).toBeNull();
    expect(whsDeSku({ A: { 11: 1 } }, '')).toBeNull();
  });
});

describe('SKU con minúsculas en SAP', () => {
  it('Reparto: asigna 8 con 150 en stock', async () => {
    const state = {
      app_config: { stock_snapshot: snapshot({ 11: 150 }) },
      ingresos_reparto: { I1: { sku: SKU, status: 'pending', clientesBO: [] } },
      pedidos: { p1: pedido({ state: 'BO' }) },
    };
    const r = await applyRepartoManualCore(
      { fbDb: makeDb(state), now: () => NOW },
      {
        ingresoId: 'I1',
        assignments: [{ pedidoId: 'p1', lineIndex: 0, qtyAsignada: 8 }],
        appliedByEmail: 'prueba@example.com',
      }
    );
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(state.pedidos.p1.lines[0]).toMatchObject({ state: 'ASIG', qtyOpen: 8 });
  });

  it('Reparto: sigue rechazando más de lo que hay', async () => {
    const state = {
      app_config: { stock_snapshot: snapshot({ 11: 5 }) },
      ingresos_reparto: { I1: { sku: SKU, status: 'pending', clientesBO: [] } },
      pedidos: { p1: pedido({ state: 'BO' }) },
    };
    const r = await applyRepartoManualCore(
      { fbDb: makeDb(state), now: () => NOW },
      {
        ingresoId: 'I1',
        assignments: [{ pedidoId: 'p1', lineIndex: 0, qtyAsignada: 8 }],
        appliedByEmail: 'prueba@example.com',
      }
    );
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain('actual=5');
    expect(state.pedidos.p1.lines[0].state).toBe('BO');
  });

  it('Pedido nuevo: con stock queda confirmado, no en backorder', async () => {
    const state = { app_config: { stock_snapshot: snapshot({ 11: 150 }) }, pedidos: {} };
    const r = await commitPedidoCore(/** @type {any} */ ({ fbDb: makeDb(state), now: () => NOW }), {
      draftId: 'd1',
      cardCode: 'C1',
      clientName: 'Cliente Prueba',
      origen: 'manual',
      lines: [{ sku: SKU, cantidad: 8, precio: 100 }],
      clientVersion: 'v1670',
      ownerUid: 'U1',
      ownerEmail: 'prueba@example.com',
    });
    expect(r.ok).toBe(true);
    expect(r.lines[0]).toMatchObject({ qtyConfirmed: 8, qtyBO: 0 });
  });

  it('Consulta en vivo a SAP: devuelve la clave en mayúsculas, como la buscan', async () => {
    const r = await fetchStockLiveCore(
      /** @type {any} */ ({
        sapConfig: {
          url: 'https://sap.test',
          fetch: async () => ({
            ok: true,
            status: 200,
            json: async () => ({
              value: [
                {
                  ItemCode: SKU,
                  ItemWarehouseInfoCollection: [
                    { WarehouseCode: '11', InStock: 150, Committed: 0 },
                  ],
                },
              ],
            }),
          }),
        },
        acquireSlCookie: async () => 'c',
        releaseSlCookie: () => {},
      }),
      { skus: ['SKU-26BLUE'] }
    );
    expect(r.fisicoDep11).toEqual({ 'SKU-26BLUE': 150 });
    expect(r.skusSnapshot).toEqual([]);
  });

  it('Confirmación automática: no manda a backorder lo que tiene stock', async () => {
    const state = {
      app_config: { stock_snapshot: snapshot({ 11: 150 }), auto_confirm: { enabled: true } },
      pedidos: {
        p1: pedido(
          { state: 'confirmed' },
          { stage: 'pending', confirmedAt: new Date(NOW.getTime() - 3_600_000).toISOString() }
        ),
      },
    };
    await autoConfirmPendingPedidos(
      /** @type {any} */ ({ fbDb: makeDb(state), now: () => NOW.getTime(), log: () => {} })
    );
    expect(state.pedidos.p1.stage).toBe('confirmed');
    expect(state.pedidos.p1.lines).toHaveLength(1);
    expect(state.pedidos.p1.lines[0]).toMatchObject({ state: 'confirmed', qtyOpen: 8 });
  });

  it('Tránsito: no cierra el reparto si todavía hay unidades en camino', async () => {
    const state = {
      ingresos_reparto: { T1: { sku: SKU, status: 'pending', source: 'dep12', warehouse: 12 } },
      pedidos: { p1: pedido({ state: 'BO' }) },
    };
    const r = await reconcileRepartosFaltantes(
      { fbDb: makeDb(state), now: () => NOW },
      snapshot({ 11: 0, 12: 20 })
    );
    expect(r.errors).toEqual([]);
    expect(r.autoCerrados).toEqual([]);
  });

  it('Tránsito: al llegar al depósito pasa a stock físico', async () => {
    const state = { pedidos: { p1: pedido({ state: 'ASIG', enTransito: true }) } };
    const r = await scanDep12ToDep11Transitions(
      { fbDb: makeDb(state), now: () => NOW },
      snapshot({ 11: 8, 12: 0 })
    );
    expect(r.errors).toEqual([]);
    expect(state.pedidos.p1.lines[0].enTransito).toBe(false);
  });

  it('Control de sobreasignadas: encuentra el stock y no propone bajas', async () => {
    const state = { pedidos: { p1: pedido({ state: 'ASIG', asigReserva: true }) } };
    const r = await revertSobreAsignadas(
      { fbDb: makeDb(state), now: () => NOW },
      snapshot({ 11: 150 }),
      { dryRun: true }
    );
    expect(r.errors).toEqual([]);
    expect(r.revertidas).toEqual([]);
  });
});
