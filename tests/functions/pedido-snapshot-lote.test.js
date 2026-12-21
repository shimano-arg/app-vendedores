// Mejora de velocidad 6: el recálculo guarda stock_snapshot/{SKU} en lotes en
// vez de uno por uno, con exactamente los mismos datos.
import { describe, expect, it, vi } from 'vitest';
import { recalcSnapshotForSkus } from '../../functions/core/pedido-snapshot-core.js';

const pedido = (cc, lines) => ({
  clientCardCode: cc,
  closedAt: null,
  transferidoSAP: { docNum: 1 },
  createdAt: new Date().toISOString(),
  confirmedAt: new Date().toISOString(),
  lines,
});
const linea = (code, state, qtyOpen) => ({ code, state, qty: qtyOpen, qtyOpen });

/**
 * Firestore falso con lotes. `fallaLote`: el commit del lote tira error.
 * `idsInvalidos`: un set de esos documentos tira error (como un SKU con '/').
 */
function base(pedidos, { flags = {}, fallaLote = false, idsInvalidos = [], conLote = true } = {}) {
  const guardados = [];
  const lotes = [];
  const query = {
    where: () => query,
    select: () => query,
    get: async () => ({
      forEach: (fn) => pedidos.forEach((p) => fn({ data: () => p, exists: true })),
      size: pedidos.length,
    }),
  };
  const docGlobal = {
    get: async () => ({ exists: true, data: () => ({}) }),
    set: async () => {},
    update: async () => {},
  };
  const db = {
    guardados,
    lotes,
    collection: (nombre) => ({
      where: () => query,
      doc: (id) => ({
        _col: nombre,
        _id: id,
        set: async (data, opts) => {
          if (idsInvalidos.includes(id)) throw new Error(`id inválido ${id}`);
          guardados.push({ id, data, opts, enLote: false });
        },
      }),
    }),
    doc: (ruta) => {
      if (ruta === 'app_config/sap_sync_state') {
        return { get: async () => ({ exists: true, data: () => ({ mode: 'active' }) }) };
      }
      if (ruta === 'app_config/feature_flags') {
        return { get: async () => ({ exists: true, data: () => flags }) };
      }
      return docGlobal;
    },
  };
  if (conLote) {
    db.batch = () => {
      const ops = [];
      return {
        set: (ref, data, opts) => {
          ops.push({ id: ref._id, data, opts });
        },
        commit: async () => {
          if (fallaLote || ops.some((o) => idsInvalidos.includes(o.id)))
            throw new Error('lote rechazado');
          lotes.push(ops.length);
          for (const o of ops) guardados.push({ ...o, enLote: true });
        },
      };
    };
  }
  return db;
}

const PEDIDOS = [
  pedido('C1', [linea('A', 'ASIG', 2), linea('B', 'BO', 3)]),
  pedido('C2', [linea('A', 'BO', 1), linea('C', 'ASIG', 4)]),
];
const sinFechas = (g) =>
  g
    .map(({ id, data, opts }) => ({ id, opts, data: { ...data, _computedAt: 'x' } }))
    .sort((a, b) => a.id.localeCompare(b.id));

describe('recálculo con guardado en lote', () => {
  it('guarda todos los artículos en un solo lote', async () => {
    const db = base(PEDIDOS);
    const r = await recalcSnapshotForSkus({ fbDb: db }, new Set(['A', 'B', 'C']));
    expect(db.lotes).toEqual([3]);
    expect(db.guardados.every((g) => g.enLote)).toBe(true);
    expect(r.perSkuShadowWritten).toBe(3);
  });

  it('los datos guardados son idénticos a los de guardar uno por uno', async () => {
    const enLote = base(PEDIDOS);
    const unoPorUno = base(PEDIDOS, { conLote: false });
    await recalcSnapshotForSkus({ fbDb: enLote }, new Set(['A', 'B', 'C']));
    await recalcSnapshotForSkus({ fbDb: unoPorUno }, new Set(['A', 'B', 'C']));
    expect(sinFechas(enLote.guardados)).toEqual(sinFechas(unoPorUno.guardados));
    expect(unoPorUno.guardados.find((g) => g.id === 'A').data).toMatchObject({
      asignadas: { total: 2, byClient: { C1: 2 } },
      backorderApp: { total: 1, byClient: { C2: 1 } },
    });
  });

  it('con muchos artículos parte en lotes de hasta 400', async () => {
    const skus = Array.from({ length: 950 }, (_, i) => `S${i}`);
    const db = base([
      pedido(
        'C1',
        skus.map((s) => linea(s, 'ASIG', 1))
      ),
    ]);
    const r = await recalcSnapshotForSkus({ fbDb: db }, new Set(skus));
    expect(db.lotes).toEqual([400, 400, 150]);
    expect(r.perSkuShadowWritten).toBe(950);
  });

  it('si el lote falla, guarda uno por uno como antes y los demás no se pierden', async () => {
    const db = base(PEDIDOS, { idsInvalidos: ['B'] });
    const log = vi.fn();
    const r = await recalcSnapshotForSkus({ fbDb: db, log }, new Set(['A', 'B', 'C']));
    expect(db.lotes).toEqual([]);
    expect(db.guardados.map((g) => g.id).sort()).toEqual(['A', 'C']);
    expect(r.perSkuShadowWritten).toBe(2);
    expect(log).toHaveBeenCalledWith(
      'writePerSkuShadowSnapshot FAIL',
      expect.objectContaining({ sku: 'B' })
    );
  });

  it('con el interruptor recalc_escritura_lote_disabled guarda uno por uno', async () => {
    const db = base(PEDIDOS, { flags: { recalc_escritura_lote_disabled: true } });
    await recalcSnapshotForSkus({ fbDb: db }, new Set(['A', 'B', 'C']));
    expect(db.lotes).toEqual([]);
    expect(db.guardados).toHaveLength(3);
  });

  it('el registro lleva cuántos pedidos leyó y cuánto tardó', async () => {
    const log = vi.fn();
    await recalcSnapshotForSkus({ fbDb: base(PEDIDOS), log }, new Set(['A']));
    const done = log.mock.calls.find(([m]) => m === 'recalcSnapshotForSkus done')[1];
    expect(done.pedidosLeidos).toBe(2);
    expect(typeof done.durMs).toBe('number');
  });
});
