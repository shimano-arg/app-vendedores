/**
 * Caso 2026-12-14: un SKU aparecía 2 veces en Reparto, en "Tránsito dep 12: 0",
 * con mercadería libre en dep 11. Los ingresos dep12 nunca se cerraban al
 * llegar la mercadería y tapaban el reparto del depósito. Datos ficticios.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createIngresosRepartoFromDelta,
  reconcileRepartosFaltantes,
} from '../../functions/core/reparto-core.js';

const NOW = new Date('2026-12-14T16:00:00Z');
const HOY = '2026-12-10T12:00:00Z';

function fakeDb(data) {
  let n = 0;
  const snapDoc = (c, id) => ({
    id,
    exists: !!(data[c] && data[c][id]),
    data: () => data[c] && data[c][id],
    ref: { c, id },
  });
  const query = (c, fs, max) => ({
    where: (f, op, v) => query(c, [...fs, [f, op, v]], max),
    limit: (m) => query(c, fs, m),
    get: async () => {
      const docs = Object.keys(data[c] || {})
        .filter((id) =>
          fs.every(([f, op, v]) => {
            const x = data[c][id][f] ?? null;
            return op === 'in' ? v.includes(x) : x === v;
          })
        )
        .slice(0, max)
        .map((id) => snapDoc(c, id));
      return { docs, empty: !docs.length, forEach: (cb) => docs.forEach(cb) };
    },
    add: async (d) => {
      const id = `nuevo${++n}`;
      data[c] = data[c] || {};
      data[c][id] = d;
      return { id };
    },
    doc: (id) => ({
      c,
      id,
      get: async () => snapDoc(c, id),
      update: async (u) => Object.assign(data[c][id], u),
    }),
  });
  return {
    collection: (c) => query(c, [], Number.POSITIVE_INFINITY),
    doc: (p) => query(p.split('/')[0], []).doc(p.split('/')[1]),
    batch: () => {
      const ops = [];
      return {
        update: (r, u) => ops.push([r, u]),
        commit: async () => ops.forEach(([r, u]) => Object.assign(data[r.c][r.id], u)),
      };
    },
  };
}

const transito = (extra) => ({
  sku: 'ABC',
  source: 'dep12',
  warehouse: 12,
  status: 'pending',
  qtyIngresada: 10,
  clientesBO: [],
  detectedAt: '2026-12-01T00:00:00Z',
  ...extra,
});
const base = (ingresos) => ({
  ingresos_reparto: ingresos,
  pedidos: {
    p1: {
      closedAt: null,
      clientCardCode: 'C1',
      clientName: 'CLIENTE',
      createdAt: HOY,
      lines: [{ code: 'ABC', state: 'BO', qty: 8, qtyOpen: 8 }],
    },
  },
});
const snap = (w) => ({ warehouseBreakdown: w });
const deps = (data) => ({ fbDb: fakeDb(data), now: () => NOW, log() {} });
const activos = (data) =>
  Object.values(data.ingresos_reparto).filter((d) => ['pending', 'in_progress'].includes(d.status));

describe('reconcileRepartosFaltantes con ingresos de tránsito', () => {
  it('cierra los de tránsito agotado y crea el del depósito', async () => {
    const data = base({ t1: transito(), t2: transito() });
    await reconcileRepartosFaltantes(deps(data), snap({ ABC: { 11: 5, 12: 0 } }));
    expect(data.ingresos_reparto.t1.status).toBe('done');
    expect(data.ingresos_reparto.t2.status).toBe('done');
    expect(data.ingresos_reparto.t1.closureReason).toBe('transito_agotado_auto');
    const a = activos(data);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ sku: 'ABC', source: 'reconciliation', qtyIngresada: 5 });
  });

  it('con tránsito vigente deja uno solo, el más nuevo, y no toca el depósito', async () => {
    const data = base({
      viejo: transito(),
      nuevo: transito({ detectedAt: '2026-12-09T00:00:00Z' }),
    });
    await reconcileRepartosFaltantes(deps(data), snap({ ABC: { 11: 0, 12: 4 } }));
    expect(data.ingresos_reparto.nuevo.status).toBe('pending');
    expect(data.ingresos_reparto.viejo.status).toBe('done');
    expect(activos(data)).toHaveLength(1);
  });

  it('un tránsito vigente no tapa el stock del depósito', async () => {
    const data = base({ t1: transito() });
    await reconcileRepartosFaltantes(deps(data), snap({ ABC: { 11: 5, 12: 4 } }));
    expect(data.ingresos_reparto.t1.status).toBe('pending');
    expect(
      activos(data)
        .map((d) => d.source)
        .sort()
    ).toEqual(['dep12', 'reconciliation']);
  });

  it('si el stock no trae dep 12 no cierra nada', async () => {
    const data = base({ t1: transito() });
    await reconcileRepartosFaltantes(deps(data), snap({ ABC: { 11: 0 } }));
    expect(data.ingresos_reparto.t1.status).toBe('pending');
  });
});

describe('createIngresosRepartoFromDelta', () => {
  it('lo que entra a dep 11 no se suma al ingreso de tránsito', async () => {
    const data = base({ t1: transito() });
    const r = await createIngresosRepartoFromDelta(
      deps(data),
      snap({ ABC: { 11: 0, 12: 6 } }),
      snap({ ABC: { 11: 6, 12: 0 } })
    );
    expect(data.ingresos_reparto.t1.qtyIngresada).toBe(10);
    expect(r.created).toHaveLength(1);
    expect(data.ingresos_reparto[r.created[0]]).toMatchObject({ sku: 'ABC', qtyIngresada: 6 });
    expect(data.ingresos_reparto[r.created[0]].warehouse).toBeUndefined();
  });
});

describe('trigger de stock', () => {
  it('ninguna función se exporta con dos nombres (Firebase la correría dos veces)', () => {
    const src = readFileSync('functions/index.js', 'utf8');
    expect(src.match(/^export const \w+ = on\w+;$/gm)).toBeNull();
    expect(src.match(/createIngresosRepartoFromDelta\(deps, before, after\)/g)).toHaveLength(1);
  });
});
