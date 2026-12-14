// @ts-check
/**
 * v1649: reparto sobre un SKU con BO y SIN físico en dep 11
 * (ingreso source='manual-sin-fisico', creado por applyRepartoManualCF).
 *
 * El caso central es físico=0: los TRES topes de stock del core (bruto, libre
 * y E5 dentro de la transacción) tienen que dejarlo pasar. Si hay físico, los
 * topes v1575 anti sobre-asignación siguen vigentes.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  applyRepartoManualCore,
  debeBorrarIngresoVirtual,
} from '../../functions/core/reparto-core.js';

const SKU = 'SKU-V';

/** @param {{fisico: number, source?: string, asigApp?: number, lines?: any[]}} cfg */
function makeDeps({ fisico, source = 'manual-sin-fisico', asigApp = 0, lines }) {
  /** @type {Record<string, Record<string, any>>} */
  const state = {
    pedidos: {
      p1: {
        closedAt: null,
        clientCardCode: 'C1',
        lines: lines || [{ code: SKU, state: 'BO', qty: 5, qtyOpen: 5 }],
      },
    },
    ingresos_reparto: {
      ing1: {
        sku: SKU,
        qtyIngresada: 3,
        status: 'in_progress',
        source,
        clientesBO: [{ pedidoId: 'p1', lineIndex: 0, clientCardCode: 'C1', qtyBackorder: 5 }],
      },
    },
    app_config: {
      stock_snapshot: {
        warehouseBreakdown: { [SKU]: { 11: fisico, 12: 0 } },
        asigBySkuApp: { [SKU]: asigApp },
      },
    },
  };
  /** @param {string} col @param {string} id */
  const makeRef = (col, id) => ({
    id,
    async get() {
      const d = state[col] && state[col][id];
      return { exists: !!d, data: () => d };
    },
    /** @param {any} data */
    async update(data) {
      state[col][id] = { ...state[col][id], ...data };
    },
  });
  const fbDb = {
    /** @param {string} name */
    collection: (name) => ({
      /** @param {string} id */
      doc: (id) => makeRef(name, id),
      add: async () => ({ id: 'log1' }),
      where: () => ({
        get: async () => ({
          /** @param {(d: any) => void} cb */
          forEach: (cb) =>
            Object.entries(state[name] || {}).forEach(([id, d]) => cb({ id, data: () => d })),
        }),
      }),
    }),
    /** @param {(tx: any) => Promise<any>} fn */
    runTransaction: async (fn) =>
      fn({
        get: (/** @type {any} */ ref) => ref.get(),
        update: (/** @type {any} */ ref, /** @type {any} */ data) => ref.update(data),
      }),
  };
  return { fbDb, log: vi.fn(), state };
}

/** @param {any} deps @param {number} qty */
const asignar = (deps, qty) =>
  applyRepartoManualCore(deps, {
    ingresoId: 'ing1',
    assignments: [{ pedidoId: 'p1', lineIndex: 0, qtyAsignada: qty }],
    eliminations: [],
    appliedByEmail: 'test@example.com',
  });

describe('v1649 reparto sin ingreso físico', () => {
  it('físico 0: asigna 3 de 5, deja 2 en BO y cierra el ingreso', async () => {
    const deps = makeDeps({ fisico: 0 });
    const r = await asignar(deps, 3);
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    const lines = deps.state.pedidos.p1.lines;
    expect(lines[0]).toMatchObject({ state: 'BO', qtyOpen: 2 });
    expect(lines[1]).toMatchObject({ state: 'ASIG', qtyOpen: 3, asigFromReparto: 'ing1' });
    expect(deps.state.ingresos_reparto.ing1.status).toBe('done');
  });

  it('físico 0 con ASIG previas del mismo SKU: también asigna', async () => {
    const r = await asignar(makeDeps({ fisico: 0, asigApp: 2 }), 5);
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('con físico en dep 11 NO saltea los topes: bloquea la sobre-asignación', async () => {
    const deps = makeDeps({ fisico: 2 });
    const r = await asignar(deps, 5);
    expect(r.ok).toBe(false);
    expect(r.applied).toEqual([]);
    expect(deps.state.pedidos.p1.lines[0]).toMatchObject({ state: 'BO', qtyOpen: 5 });
  });

  it('con físico suficiente y sin ingreso registrado: asigna normalmente', async () => {
    const deps = makeDeps({ fisico: 39 });
    const r = await asignar(deps, 3);
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(deps.state.pedidos.p1.lines[0]).toMatchObject({ state: 'BO', qtyOpen: 2 });
  });

  it('ingreso común con físico 0 sigue bloqueado', async () => {
    const r = await asignar(makeDeps({ fisico: 0, source: 'delta' }), 3);
    expect(r.ok).toBe(false);
  });
});

describe('v1649 rollback del ingreso virtual', () => {
  it('borra solo si no se aplicó nada', () => {
    expect(debeBorrarIngresoVirtual({ ok: false, applied: [], eliminated: [] })).toBe(true);
    expect(debeBorrarIngresoVirtual({ ok: false, applied: [] })).toBe(true);
    expect(debeBorrarIngresoVirtual({ ok: true, applied: [{}] })).toBe(false);
  });
  it('conserva el registro si los pedidos ya se modificaron', () => {
    expect(debeBorrarIngresoVirtual({ ok: false, applied: [{}], eliminated: [] })).toBe(false);
    expect(debeBorrarIngresoVirtual({ ok: false, applied: [], eliminated: [{}] })).toBe(false);
  });
});
