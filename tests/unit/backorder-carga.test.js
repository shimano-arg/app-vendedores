// @ts-check
import { describe, expect, it } from 'vitest';
import {
  bajarLineas,
  calcularFilas,
  marcaVigente,
  normSku,
  repartirEntrega,
  resolver,
  sueltasDe,
} from '../../src/pure/backorder-carga.js';

const base = { p: 45, w: 0, y: 10, libre: 100, puedeBajar: true };

describe('resolver', () => {
  it.each([
    // e, q, n, renglón, quitar
    [0, 20, 0, 0, 25],
    [0, 45, 0, 0, 0],
    [0, 55, 10, 10, 0],
    [0, 0, 0, 0, 45],
    [10, 35, 0, 10, 0],
    [5, 50, 10, 10, 0],
    [10, 45, 10, 10, 0],
  ])('45+10, entregar %i, dejar %i', (e, q, n, qtyRenglon, quitarDePedidos) => {
    expect(resolver({ ...base, e, q })).toEqual({ ok: true, n, qtyRenglon, quitarDePedidos });
  });

  it('lo que espera en la orden se saca antes que los pedidos', () => {
    expect(resolver({ ...base, p: 30, w: 15, e: 0, q: 30 })).toEqual({
      ok: true,
      n: 0,
      qtyRenglon: 0,
      quitarDePedidos: 0,
    });
  });

  it.each([
    ['', 0],
    [null, 0],
    [-1, 0],
    [1.5, 0],
    [20, Number.NaN],
    ['20', 0],
    [20, undefined],
  ])('rechaza q=%s e=%s', (q, e) => {
    expect(resolver({ ...base, q, e })).toEqual({ ok: false, motivo: 'NUMERO' });
  });

  it('rechaza más de X+Y, más que el stock y bajar sin permiso', () => {
    expect(resolver({ ...base, e: 0, q: 56 }).motivo).toBe('MAXIMO');
    expect(resolver({ ...base, libre: 3, e: 4, q: 40 }).motivo).toBe('STOCK');
    expect(resolver({ ...base, puedeBajar: false, e: 0, q: 44 }).motivo).toBe('SIN_PERMISO');
    expect(resolver({ ...base, puedeBajar: false, e: 0, q: 45 }).ok).toBe(true);
  });
});

describe('repartirEntrega', () => {
  it.each([
    [10, 0, 0, 10],
    [5, 10, 5, 0],
    [10, 10, 0, 0],
    [4, 0, 0, 4],
    [0, 10, 10, 0],
  ])('entrega %i con demanda nueva %i', (d, n, boNuevo, descontarViejo) =>
    expect(repartirEntrega({ d, n })).toEqual({ boNuevo, descontarViejo })
  );
});

/** @param {string} id @param {string|null} createdAt @param {any[]} lines @param {any} [extra] */
const ped = (id, createdAt, lines, extra = {}) => ({
  id,
  orderNumber: `N-${id}`,
  createdAt,
  closedAt: null,
  assignedVendorUid: 'u1',
  lines,
  ...extra,
});
/** @param {string} code @param {number} qtyOpen @param {string} [state] @param {any} [extra] */
const bo = (code, qtyOpen, state = 'BO', extra = {}) => ({
  code,
  state,
  qty: qtyOpen,
  qtyOpen,
  qtyCancelled: 0,
  ...extra,
});

const sep = () => ped('sep', '2026-09-30T10:00:00.000Z', [bo('FX-DEMO', 30)]);
const nov = () => ped('nov', '2026-11-15T10:00:00.000Z', [bo('FX-DEMO', 15)]);

describe('normSku', () => {
  it('recorta y pasa a mayúsculas', () => {
    expect(normSku('  fx-demo ')).toBe('FX-DEMO');
    expect(normSku(null)).toBe('');
  });
});

describe('sueltasDe y marcaVigente', () => {
  const marca = { v: 1, e: 10, n: 0, q: 0, qty: 10, requestId: 'r1' };
  it('descuenta las asignadas', () => {
    expect(sueltasDe({ qty: 15, asigRefs: [{ qtyAsignada: 5 }] })).toBe(10);
    expect(sueltasDe({ qty: 15 })).toBe(15);
  });
  it('la marca vale si qty coincide con las sueltas', () => {
    const item = { qty: 15, asigRefs: [{ qtyAsignada: 5 }], boCarga: marca };
    expect(marcaVigente(item)).toEqual(marca);
    expect(marcaVigente({ ...item, qty: 16 })).toBeNull();
    expect(marcaVigente({ qty: 10 })).toBeNull();
    expect(marcaVigente({ qty: 10, boCarga: { ...marca, v: 2 } })).toBeNull();
  });
});

describe('bajarLineas', () => {
  const meta = { at: '2026-12-15T12:00:00.000Z', by: 'u@demo', requestId: 'req1' };
  it('baja primero el más nuevo y cancela lo que llega a cero', () => {
    const entrada = [sep(), nov()];
    const copia = JSON.stringify(entrada);
    const out = bajarLineas(entrada, 'fx-demo', 25, meta);
    expect(JSON.stringify(entrada)).toBe(copia);
    expect(out.get('nov')?.[0]).toMatchObject({
      state: 'cancelled',
      qtyOpen: 0,
      qtyCancelled: 15,
      cancelReason: 'ajuste-backorder-carga',
      cancelledAt: meta.at,
      cancelledBy: meta.by,
    });
    expect(out.get('sep')?.[0]).toMatchObject({
      state: 'BO',
      qtyOpen: 20,
      qtyCancelled: 10,
      qty: 30,
    });
    expect(JSON.stringify(out)).not.toContain('undefined');
  });
  it('no toca ASIG, confirmed ni pedidos sin cambio', () => {
    const p = ped('a', '2026-10-01T00:00:00.000Z', [
      bo('FX-DEMO', 5, 'ASIG'),
      bo('FX-DEMO', 5, 'confirmed'),
    ]);
    const out = bajarLineas([p, sep()], 'FX-DEMO', 5, meta);
    expect([...out.keys()]).toEqual(['sep']);
  });
  it('sin fecha cuenta como el más viejo', () => {
    const sinFecha = ped('x', null, [bo('FX-DEMO', 10)]);
    const out = bajarLineas([sinFecha, sep()], 'FX-DEMO', 10, meta);
    expect([...out.keys()]).toEqual(['sep']);
  });
  it('acepta Timestamp de Firestore y el campo sku', () => {
    const ts = { toMillis: () => Date.parse('2026-12-01T00:00:00Z') };
    const p = ped('ts', /** @type {any} */ (ts), [
      { sku: 'fx-demo', state: 'BO', qty: 4, qtyOpen: 4 },
    ]);
    const out = bajarLineas([sep(), p], 'FX-DEMO', 4, meta);
    expect(out.get('ts')?.[0].state).toBe('cancelled');
  });
});

describe('calcularFilas', () => {
  const nuevas = [{ sku: 'FX-DEMO', desc: 'Demo', qty: 10, asignadas: 0 }];
  it('une variantes del SKU, suma renglones y ordena orígenes del más nuevo al más viejo', () => {
    const p2 = ped('dup', '2026-10-10T00:00:00.000Z', [bo('fx-demo ', 3), bo('FX-DEMO', 2)]);
    const r = calcularFilas({
      pedidos: [sep(), p2, nov()],
      espera: [],
      nuevas: [{ sku: 'fx-demo ', desc: 'Demo', qty: 10, asignadas: 0 }],
      libre: { 'FX-DEMO': 100 },
    });
    expect(r.otros).toEqual([]);
    expect(r.repetidos).toHaveLength(1);
    const f = r.repetidos[0];
    expect(f).toMatchObject({
      sku: 'FX-DEMO',
      desc: 'Demo',
      p: 50,
      w: 0,
      x: 50,
      y: 10,
      libre: 100,
      eInicial: 0,
    });
    expect(f.origenes.map((o) => o.pedidoId)).toEqual(['nov', 'dup', 'sep']);
    expect(f.origenes[1]).toEqual({
      pedidoId: 'dup',
      orderNumber: 'N-dup',
      fecha: '2026-10-10T00:00:00.000Z',
      qty: 5,
    });
  });
  it('ignora cerrados, excluidos, ASIG y confirmed; informa asignadas', () => {
    const cerrado = ped('c', '2026-10-01T00:00:00.000Z', [bo('FX-DEMO', 9)], { closedAt: 'x' });
    const otro = ped('o', '2026-10-02T00:00:00.000Z', [bo('FX-DEMO', 7)]);
    const mix = ped('m', '2026-10-03T00:00:00.000Z', [
      bo('FX-DEMO', 4, 'ASIG'),
      bo('FX-DEMO', 6, 'confirmed'),
      bo('FX-DEMO', 2),
    ]);
    const r = calcularFilas({
      pedidos: [cerrado, otro, mix],
      espera: [],
      nuevas,
      libre: {},
      excluirPedidoId: 'o',
    });
    expect(r.repetidos[0]).toMatchObject({ p: 2, x: 2, asignadas: 4, libre: 0 });
  });
  it('marca posibleDuplicado cuando y es igual a un origen', () => {
    const r = calcularFilas({
      pedidos: [ped('a', null, [bo('FX-DEMO', 10)])],
      espera: [],
      nuevas,
      libre: {},
    });
    expect(r.repetidos[0].posibleDuplicado).toBe(true);
    const r2 = calcularFilas({ pedidos: [sep()], espera: [], nuevas, libre: {} });
    expect(r2.repetidos[0].posibleDuplicado).toBe(false);
    expect(r2.repetidos[0].origenes[0].fecha).toBe('2026-09-30T10:00:00.000Z');
    const r3 = calcularFilas({
      pedidos: [ped('a', null, [bo('FX-DEMO', 10)])],
      espera: [],
      nuevas,
      libre: {},
    });
    expect(r3.repetidos[0].origenes[0].fecha).toBeNull();
  });
  it('las asignadas de la fila nueva no cuentan en y; y=0 no es repetido', () => {
    const r = calcularFilas({
      pedidos: [sep()],
      espera: [],
      nuevas: [{ sku: 'FX-DEMO', desc: 'Demo', qty: 10, asignadas: 4 }],
      libre: {},
    });
    expect(r.repetidos[0].y).toBe(6);
    const r0 = calcularFilas({
      pedidos: [sep()],
      espera: [],
      nuevas: [{ sku: 'FX-DEMO', desc: 'Demo', qty: 4, asignadas: 4 }],
      libre: {},
    });
    expect(r0.repetidos).toEqual([]);
    expect(r0.otros.map((f) => f.sku)).toEqual(['FX-DEMO']);
  });
  it('SKUs con X>0 que no están en nuevas van a otros', () => {
    const r = calcularFilas({ pedidos: [sep()], espera: [], nuevas: [], libre: { 'FX-DEMO': 8 } });
    expect(r.repetidos).toEqual([]);
    expect(r.otros[0]).toMatchObject({ sku: 'FX-DEMO', p: 30, y: 0, libre: 8 });
  });
  it('lo que espera en la orden suma a w; con marca vigente w es n y eInicial es e', () => {
    const suelto = { sku: 'fx-demo', qty: 6 };
    const r = calcularFilas({ pedidos: [sep()], espera: [suelto], nuevas, libre: {} });
    expect(r.repetidos[0]).toMatchObject({ p: 30, w: 6, x: 36, eInicial: 0 });
    const marcado = {
      sku: 'FX-DEMO',
      qty: 10,
      boCarga: { v: 1, e: 10, n: 0, q: 0, qty: 10, requestId: 'r' },
    };
    const r2 = calcularFilas({ pedidos: [sep()], espera: [marcado], nuevas, libre: {} });
    expect(r2.repetidos[0]).toMatchObject({ w: 0, x: 30, eInicial: 10 });
  });
  it('un renglón mixto aporta solo sus sueltas', () => {
    const mixto = { sku: 'FX-DEMO', qty: 15, asigRefs: [{ qtyAsignada: 5 }] };
    const r = calcularFilas({ pedidos: [], espera: [mixto], nuevas, libre: {} });
    expect(r.repetidos[0]).toMatchObject({ p: 0, w: 10, x: 10 });
  });
});
