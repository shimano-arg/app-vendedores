// Confirmar con decisión de backorder: lo elegido es exacto y se guarda todo junto.
import { describe, expect, it } from 'vitest';
import { PACHI_UIDS } from '../../functions/core/caller-role-gate.js';
import { commitPedidoCore } from '../../functions/core/commit-pedido-core.js';
import { AHORA, AT, asentar, HACE_UN_MINUTO, makeDb } from './commit-pedido-db-falsa.js';

const linea = (code, state, n, extra = {}) => ({ code, state, qty: n, qtyOpen: n, ...extra });
const bo = (n, extra, code = 'CANA1') => linea(code, 'BO', n, extra);
const asig = (n, extra) =>
  linea('CANA1', 'ASIG', n, { asigAt: '2026-12-14T00:00:00.000Z', asigReserva: true, ...extra });
const pedido = (mes, lines, extra = {}) => ({
  clientCardCode: 'C100',
  assignedVendorUid: 'vde-1',
  ownerUid: 'otro',
  closedAt: null,
  createdAt: `2026-${mes}-01T00:00:00.000Z`,
  lines,
  ...extra,
});
/** 45 de CANA1: 30 en septiembre y 15 en noviembre. */
const cuarentaYCinco = () => ({ sep: pedido('09', [bo(30)]), nov: pedido('11', [bo(15)]) });
const enEspera = (items, extra = {}) => ({
  clientCardCode: 'C100',
  orderNumber: 700,
  ownerUid: 'vde-1',
  assignedVendorUid: 'vde-1',
  createdAt: '2026-12-01T00:00:00.000Z',
  stage: 'pending',
  closedAt: null,
  items,
  ...extra,
});
// q inflado a propósito: solo informa, no entra en ningún cálculo.
const marca = (e, n, qty = Math.max(e, n)) => ({
  v: 1,
  e,
  n,
  q: 99,
  qty,
  requestId: 'req-anterior',
});
const ref = (qtyAsignada) => ({ pedidoId: 'sep', lineIndex: 0, sku: 'CANA1', qtyAsignada });
const cana = (cantidad, extra = {}) => ({ sku: 'CANA1', cantidad, precio: 100, ...extra });
const reel = (cantidad) => cana(cantidad, { sku: 'REEL1' });
const deAsignado = (cantidad, refs) =>
  cana(cantidad, { origenLinea: 'stock-asignado', asigRefs: refs });
const dec = (e, q, xVisto = 45, sku = 'CANA1') => ({ sku, e, q, xVisto });
const carga = (decisiones = [], otros = []) => ({ version: 1, decisiones, otros });

function armar({
  modo = 'pantalla',
  pedidos = cuarentaYCinco(),
  espera = {},
  stock = { CANA1: 50 },
  config = {},
  saldos,
} = {}) {
  const db = makeDb({
    app_config: {
      backorder_carga: { modo },
      stock_snapshot: {
        updatedAt: HACE_UN_MINUTO,
        source: 'SAP',
        stockSnapshotComplete: true,
        warehouseBreakdownComplete: true,
        warehouseBreakdown: JSON.stringify(
          Object.fromEntries(Object.entries(stock).map(([k, v]) => [k, { 11: v, 12: 0 }]))
        ),
      },
      ...config,
    },
    pedidos,
    revision_waitlist: espera,
    roles: { 'vde-1': { role: 'vendedor', vendor: 'VDE UNO', internalPartnerUid: 'vdi-1' } },
    client_applications: {
      alta: {
        status: 'approved',
        cardCodeSap: 'C100',
        comercio: 'CLIENTE DE EJEMPLO',
        assignedVendor: 'VDE UNO',
      },
    },
    ...(saldos && { stock_reservation_ledger: saldos }),
  });
  const previos = Object.keys(pedidos);
  return {
    ...db,
    async confirmar(payload, deps = {}) {
      const r = await commitPedidoCore(
        { fbDb: db.fbDb, now: () => AHORA, callerRole: 'vendedor', callerUid: 'vde-1', ...deps },
        {
          draftId: 'borrador-1',
          cardCode: 'C100',
          clientName: 'CLIENTE DE EJEMPLO',
          clientVersion: 'v1600',
          origen: 'manual',
          ownerUid: deps.callerUid || 'vde-1',
          ownerEmail: 'vde@example.com',
          lines: [cana(10)],
          ...payload,
        }
      );
      await asentar();
      return r;
    },
    /** Unidades abiertas en backorder del cliente. */
    enBackorder: (sku = 'CANA1') =>
      Object.values(db.estado.pedidos)
        .flatMap((p) => p.lines)
        .filter((l) => l.state === 'BO' && l.code.trim().toUpperCase() === sku)
        .reduce((s, l) => s + l.qtyOpen, 0),
    nuevos: () =>
      Object.entries(db.estado.pedidos)
        .filter(([id]) => !previos.includes(id))
        .map(([, p]) => p),
    /** Estado y unidades abiertas de cada línea de un pedido. */
    lineas: (id) => db.estado.pedidos[id].lines.map((l) => [l.state, l.qtyOpen]),
    escriturasDe: (id) => db.ops.filter((o) => o.col === 'pedidos' && o.id === id),
    registros: (tipo) =>
      Object.values(db.estado.operations_log || {}).filter((l) => l.type === tipo),
  };
}
const confirmadas = (b) =>
  b
    .nuevos()
    .flatMap((p) => p.lines)
    .filter((l) => l.state === 'confirmed')
    .reduce((s, l) => s + l.qty, 0);
/** Estado sin registros: para comprobar que un rechazo no cambió nada. */
const foto = (b) => {
  const { operations_log, ...resto } = b.estado;
  return JSON.stringify(resto);
};

describe('cuándo se pregunta', () => {
  it.each([
    ['apagado', undefined],
    ['apagado', carga()],
    ['pantalla', undefined],
  ])('%s con boCarga %j: no pregunta y confirma como hoy', async (modo, boCarga) => {
    const b = armar({ modo });
    const r = await b.confirmar({ boCarga });
    expect(r).toMatchObject({ ok: true, boAbsorbedTotal: 10 });
    expect(confirmadas(b)).toBe(10);
    expect(b.lineas('sep')).toEqual([['BO', 20]]);
    expect(b.lineas('nov')).toEqual([['BO', 15]]);
    expect(b.registros('backorder_carga')).toEqual([]);
    const aviso = {
      type: 'backorder_carga_sin_decision',
      userUid: 'vde-1',
      cardCode: 'C100',
      origen: 'manual',
      clientVersion: 'v1600',
      skus: ['CANA1'],
      timestamp: AHORA,
      action: 'backorder_carga_sin_decision',
      entityType: 'pedidos',
      entityName: '',
      userEmail: 'vde@example.com',
      userRole: 'vendedor',
      details: { cliente: 'C100', productos: ['CANA1'] },
    };
    expect(b.registros('backorder_carga_sin_decision')).toEqual(modo === 'pantalla' ? [aviso] : []);
  });

  it.each([
    ['pantalla', carga()],
    ['exigir', undefined],
    ['exigir', carga()],
  ])('%s con boCarga %j: pregunta y no escribe', async (modo, boCarga) => {
    const dic = pedido('12', [bo(4, {}, 'REEL1')]);
    const b = armar({ modo, pedidos: { ...cuarentaYCinco(), dic } });
    const antes = foto(b);
    const r = await b.confirmar({ boCarga });
    expect(r).toMatchObject({
      ok: false,
      errorCode: 'BO_DECISION_REQUIRED',
      data: {
        clientName: 'CLIENTE DE EJEMPLO',
        repetidos: [{ sku: 'CANA1', p: 45, w: 0, x: 45, y: 10, libre: 50 }],
        otros: [{ sku: 'REEL1', x: 4 }],
        puedeBajar: { CANA1: true, REEL1: true },
        skus: ['CANA1'],
      },
    });
    expect(r.message).toBeTruthy();
    expect(foto(b)).toBe(antes);
    const rechazos = b.registros('commit_pedido_rejected');
    expect(rechazos).toMatchObject([{ errorCode: 'BO_DECISION_REQUIRED', skus: ['CANA1'] }]);
    expect(JSON.stringify(rechazos)).not.toContain('EJEMPLO');
  });

  it('el aviso se registra una sola vez aunque reintente, y no si se rechaza', async () => {
    const b = armar();
    b.contencion.fallas = 1;
    await b.confirmar();
    expect(b.registros('backorder_carga_sin_decision')).toHaveLength(1);
    const sinStock = armar({ stock: { CANA1: 3 } });
    expect((await sinStock.confirmar()).errorCode).toBe('STOCK_CHANGED');
    expect(sinStock.registros('backorder_carga_sin_decision')).toEqual([]);
  });

  it('el mismo SKU escrito distinto es un repetido', async () => {
    const b = armar({ modo: 'exigir', pedidos: { sep: pedido('09', [bo(5, {}, 'cana1 ')]) } });
    expect((await b.confirmar()).errorCode).toBe('BO_DECISION_REQUIRED');
    expect((await b.confirmar({ boCarga: carga([dec(5, 0, 5)]) })).ok).toBe(true);
    expect(confirmadas(b)).toBe(5);
    expect(b.enBackorder()).toBe(0);
  });

  it('no pregunta por unidades asignadas, SKUs sin backorder ni clientes sin código', async () => {
    const asignadas = armar({
      modo: 'exigir',
      pedidos: { sep: pedido('09', [asig(5), bo(30)]) },
      espera: { w1: enEspera([{ code: 'CANA1', qty: 5, asigRefs: [ref(5)] }]) },
    });
    const lines = [deAsignado(5, [ref(5)])];
    const r = await asignadas.confirmar({ origen: 'cpst', waitlistOrigenId: 'w1', lines });
    expect(r.ok).toBe(true);
    expect(asignadas.enBackorder()).toBe(30);

    const nuevo = armar({ modo: 'exigir', stock: { REEL1: 9 } });
    expect((await nuevo.confirmar({ lines: [reel(2)] })).ok).toBe(true);

    const pedidos = { p: pedido('09', [bo(5)], { clientCardCode: '' }) };
    const prospecto = armar({ modo: 'exigir', pedidos });
    expect((await prospecto.confirmar({ cardCode: ' ' })).ok).toBe(true);
  });

  it('apagado: respeta lo decidido y no pregunta por el resto', async () => {
    const b = armar({
      modo: 'apagado',
      pedidos: { sep: pedido('09', [bo(45), bo(8, {}, 'REEL1')]) },
      stock: { CANA1: 50, REEL1: 50 },
    });
    const r = await b.confirmar({ lines: [cana(10), reel(3)], boCarga: carga([dec(0, 20)]) });
    expect(r.ok).toBe(true);
    expect([b.enBackorder('CANA1'), b.enBackorder('REEL1')]).toEqual([20, 5]);
    expect(b.escriturasDe('sep')).toHaveLength(1);
  });
});

describe('orden en espera ya decidida', () => {
  const desdeEspera = (boCarga, { cantidad = boCarga.qty, qty = boCarga.qty, ...opts } = {}) => ({
    b: armar({
      modo: 'exigir',
      espera: { w1: enEspera([{ code: 'CANA1', qty, boCarga }]) },
      ...opts,
    }),
    payload: { waitlistOrigenId: 'w1', lines: [cana(cantidad)] },
  });

  it.each(['apagado', 'pantalla', 'exigir'])(
    '%s: entregar 10 descuenta 10 del backorder sin preguntar',
    async (modo) => {
      const { b, payload } = desdeEspera(marca(10, 0), { modo, stock: { CANA1: 10 } });
      const r = await b.confirmar(payload);
      expect(r).toMatchObject({ ok: true, boAbsorbedTotal: 10 });
      expect(confirmadas(b)).toBe(10);
      expect(b.enBackorder()).toBe(35);
      expect(b.escriturasDe('sep')).toHaveLength(1);
      expect(b.escriturasDe('nov')).toHaveLength(0);
      expect(b.estado.revision_waitlist.w1).toMatchObject({
        stage: 'consumed',
        consumedByPedidoId: r.pedidoId,
      });
      expect(b.registros('backorder_carga_sin_decision')).toEqual([]);
    }
  );

  it('entregar 5 y sumar: confirma 5 aunque haya 20 y no avisa cambio de stock', async () => {
    const { b, payload } = desdeEspera(marca(5, 10), { stock: { CANA1: 20 } });
    const r = await b.confirmar(payload);
    expect(r).toMatchObject({ ok: true, diffVsClient: null, boAbsorbedTotal: 0 });
    expect(b.nuevos()[0].lines.map((l) => [l.state, l.qty])).toEqual([
      ['confirmed', 5],
      ['BO', 5],
    ]);
    expect(b.enBackorder()).toBe(50);
  });

  it('con menos stock que lo elegido entrega lo que hay y el resto sigue pendiente', async () => {
    const { b, payload } = desdeEspera(marca(10, 0), { stock: { CANA1: 4 } });
    const antes = foto(b);
    expect(await b.confirmar(payload)).toMatchObject({
      errorCode: 'STOCK_CHANGED',
      data: { diff: [{ sku: 'CANA1', pediste: 10, podesLlevar: 4, aBackOrder: 6 }] },
    });
    expect(foto(b)).toBe(antes);
    expect((await b.confirmar({ ...payload, autoAcceptStockChange: true })).ok).toBe(true);
    expect(confirmadas(b)).toBe(4);
    expect(b.enBackorder()).toBe(41);
  });

  it('si ya no hay nada de stock no crea un pedido vacío y la demanda queda', async () => {
    const { b, payload } = desdeEspera(marca(10, 0), { stock: { CANA1: 0 } });
    const r = await b.confirmar({ ...payload, autoAcceptStockChange: true });
    expect(r).toMatchObject({ ok: true, pedidoId: null, sinPedido: true });
    expect(b.nuevos()).toEqual([]);
    expect(b.enBackorder()).toBe(45);
  });

  it.each([
    ['la cantidad de la orden cambió', marca(10, 0), { qty: 12, cantidad: 12 }],
    ['el pedido trae otra cantidad', marca(10, 0), { cantidad: 12 }],
    ['la marca no cierra', marca(10, 0, 8), {}],
    ['la marca tiene un número inválido', marca(-1, 10), {}],
  ])('vuelve a preguntar si %s', async (_n, m, opts) => {
    const { b, payload } = desdeEspera(m, opts);
    expect((await b.confirmar(payload)).errorCode).toBe('BO_DECISION_REQUIRED');
  });

  it('usa la marca guardada, no una que mande la app', async () => {
    const b = armar({ modo: 'exigir', espera: { w1: enEspera([{ code: 'CANA1', qty: 10 }]) } });
    const lines = [cana(10, { boCarga: marca(10, 0) })];
    const r = await b.confirmar({ waitlistOrigenId: 'w1', lines });
    expect(r.errorCode).toBe('BO_DECISION_REQUIRED');
  });

  it('los SKUs ya decididos no vuelven en la pregunta por los demás', async () => {
    const items = [
      { code: 'CANA1', qty: 10, boCarga: marca(10, 0) },
      { code: 'REEL1', qty: 3 },
    ];
    const b = armar({
      modo: 'exigir',
      pedidos: { sep: pedido('09', [bo(45), bo(8, {}, 'REEL1')]) },
      espera: { w1: enEspera(items) },
      stock: { CANA1: 50, REEL1: 50 },
    });
    const payload = { waitlistOrigenId: 'w1', lines: [cana(10), reel(3)] };
    const r = await b.confirmar(payload);
    expect(r.data.skus).toEqual(['REEL1']);
    expect(r.data.repetidos.map((f) => f.sku)).toEqual(['REEL1']);
    const ok = await b.confirmar({ ...payload, boCarga: carga([dec(3, 5, 8, 'REEL1')]) });
    expect(ok.ok).toBe(true);
    expect([b.enBackorder('CANA1'), b.enBackorder('REEL1')]).toEqual([35, 5]);
    expect(b.escriturasDe('sep')).toHaveLength(1);
  });

  it('si el pedido trae una decisión para un SKU marcado, vale la del pedido', async () => {
    const { b, payload } = desdeEspera(marca(10, 0));
    const r = await b.confirmar({ ...payload, boCarga: carga([dec(0, 20)]) });
    expect(r).toMatchObject({ ok: true, sinPedido: true });
    expect(b.enBackorder()).toBe(20);
  });

  it('5 asignadas y 10 sueltas a backorder: confirma 5 y el backorder viejo no baja', async () => {
    const item = { code: 'CANA1', qty: 15, asigRefs: [ref(5)], boCarga: marca(0, 10) };
    const b = armar({
      modo: 'exigir',
      pedidos: { sep: pedido('09', [asig(5), bo(30)]), nov: pedido('11', [bo(15)]) },
      espera: { w1: enEspera([item]) },
    });
    const lines = [deAsignado(15, [ref(5)])];
    const r = await b.confirmar({ origen: 'cpst', waitlistOrigenId: 'w1', lines });
    expect(r).toMatchObject({ ok: true, boAbsorbedTotal: 0 });
    expect(confirmadas(b)).toBe(5);
    expect(b.lineas('sep')).toEqual([
      ['cancelled', 0],
      ['BO', 30],
    ]);
    expect(b.enBackorder()).toBe(55);
  });
});

describe('pedido directo', () => {
  it.each([
    // e, q, lo que queda en cada pedido viejo, backorder del pedido nuevo
    [0, 55, 30, 15, 10],
    [10, 35, 20, 15, 0],
    [5, 50, 30, 15, 5],
    [10, 45, 30, 15, 0],
    [10, 20, 20, 0, 0],
    [0, 46, 30, 15, 1],
    [30, 25, 10, 15, 0], // entrega más de lo que pide ahora
  ])('45 + 10, entregar %i y dejar %i', async (e, q, sep, nov, nuevo) => {
    const b = armar();
    const r = await b.confirmar({ boCarga: carga([dec(e, q)]) });
    expect(r.ok).toBe(true);
    expect(confirmadas(b)).toBe(e);
    expect(b.estado.pedidos.sep.lines[0].qtyOpen).toBe(sep);
    expect(b.estado.pedidos.nov.lines[0].qtyOpen).toBe(nov);
    expect(b.enBackorder() - sep - nov).toBe(nuevo);
    expect(b.enBackorder()).toBe(q);
    for (const id of ['sep', 'nov']) expect(b.escriturasDe(id).length).toBeLessThanOrEqual(1);
  });

  it('una sola escritura reúne la baja, la entrega, la asignación y el historial', async () => {
    const previo = { sku: 'REEL1', delta: 1 };
    const historia = { repartoHistory: [previo], _backfill: { x: 1 } };
    const b = armar({
      pedidos: { sep: pedido('09', [asig(5), bo(45)], historia) },
      espera: { w1: enEspera([{ code: 'CANA1', qty: 15, asigRefs: [ref(5)] }]) },
    });
    const r = await b.confirmar({
      origen: 'cpst',
      waitlistOrigenId: 'w1',
      lines: [deAsignado(15, [ref(5)])],
      boCarga: carga([dec(10, 20)]),
    });
    expect(r).toMatchObject({ ok: true, boAbsorbedTotal: 10 });
    expect(confirmadas(b)).toBe(15);
    const escrituras = b.escriturasDe('sep');
    expect(escrituras).toHaveLength(1);
    const { lines, repartoHistory, _backfill, lastRepartoAt, lastRepartoBy } = escrituras[0].data;
    expect(lines[0]).toMatchObject({ state: 'cancelled', closedReason: 'waitlist-confirm' });
    expect(lines[1]).toMatchObject({
      state: 'BO',
      qtyOpen: 20,
      qtyCancelled: 25,
      ajusteBoCargaId: 'borrador-1',
    });
    const entrada = {
      sku: 'CANA1',
      delta: -15,
      baselineBefore: 45,
      newQty: 30,
      type: 'bo-carga',
      at: AT,
      by: 'vde@example.com',
      requestId: 'borrador-1',
    };
    expect(repartoHistory).toEqual([previo, entrada]);
    expect(Object.keys(_backfill)).toHaveLength(2);
    expect([lastRepartoAt, lastRepartoBy]).toEqual([AT, 'vde@example.com']);
  });

  it('una línea que baja a cero se cancela, no se borra', async () => {
    const b = armar();
    await b.confirmar({ boCarga: carga([dec(0, 20)]) });
    expect(b.estado.pedidos.nov.lines).toHaveLength(1);
    expect(b.estado.pedidos.nov.lines[0]).toMatchObject({
      code: 'CANA1',
      state: 'cancelled',
      qtyOpen: 0,
      qtyCancelled: 15,
      cancelReason: 'ajuste-backorder-carga',
    });
  });

  it('dos renglones del mismo SKU: cada uno con su precio, sin usar dos veces el stock', async () => {
    const lines = [cana(4), cana(6, { precio: 90 })];
    const completo = armar();
    await completo.confirmar({ lines, boCarga: carga([dec(7, 48)]) });
    expect(completo.nuevos()[0].lines.map((l) => [l.state, l.qty, l.precio])).toEqual([
      ['confirmed', 4, 100],
      ['confirmed', 3, 90],
      ['BO', 3, 90],
    ]);
    expect(completo.enBackorder()).toBe(48);

    const espera = { w1: enEspera([{ code: 'CANA1', qty: 10, boCarga: marca(8, 10) }]) };
    const justo = armar({ stock: { CANA1: 5 }, espera });
    await justo.confirmar({ lines, waitlistOrigenId: 'w1', autoAcceptStockChange: true });
    expect(confirmadas(justo)).toBe(5);
    expect(justo.enBackorder()).toBe(50);
  });

  it('descuenta también pedidos viejos sin el campo closedAt', async () => {
    const { closedAt, ...viejo } = pedido('09', [bo(45)]);
    const b = armar({ pedidos: { viejo } });
    await b.confirmar({ boCarga: carga([dec(10, 35)]) });
    expect(b.lineas('viejo')).toEqual([['BO', 35]]);
  });

  it('una línea vieja sin qtyOpen se descuenta igual; si nadie decidió, queda como hoy', async () => {
    const vieja = (code) => ({ code, state: 'BO', qty: 45 });
    const pedidos = () => ({ sep: pedido('09', [vieja('CANA1'), vieja('REEL1')]) });
    const stock = { CANA1: 50, REEL1: 50 };
    const b = armar({ modo: 'apagado', pedidos: pedidos(), stock });
    const lines = [cana(10), reel(10)];
    const r = await b.confirmar({ lines, boCarga: carga([dec(10, 35)]) });
    expect(r).toMatchObject({ ok: true, boAbsorbedTotal: 10 });
    expect(b.estado.pedidos.sep.lines[0]).toMatchObject({
      state: 'BO',
      qty: 45,
      qtyOpen: 35,
      qtyCancelled: 10,
    });
    expect(b.estado.pedidos.sep.lines[1]).toEqual(vieja('REEL1'));
    expect(b.escriturasDe('sep')).toHaveLength(1);

    const sinDecidir = armar({ modo: 'apagado', pedidos: pedidos(), stock });
    await sinDecidir.confirmar({ lines });
    expect(sinDecidir.estado.pedidos).toMatchObject(pedidos());
    expect(sinDecidir.escriturasDe('sep')).toHaveLength(0);
  });

  it.each([
    [30, 25, 35], // 5 asignadas + 30 elegidas
    [3, 52, 15], // lo pedido es más
  ])('entregar %i: pide el stock en vivo por la cantidad mayor', async (e, q, pedida) => {
    const b = armar({
      pedidos: { sep: pedido('09', [asig(5), bo(45)]) },
      espera: { w1: enEspera([{ code: 'CANA1', qty: 15, asigRefs: [ref(5)] }]) },
    });
    const consultas = [];
    const fetchStockLive = async (c) => {
      consultas.push(c.qtyPedida);
      return { ok: true, skusLive: [], fisicoDep11: {} };
    };
    const lines = [deAsignado(15, [ref(5)])];
    const boCarga = carga([dec(e, q)]);
    const payload = { origen: 'cpst', waitlistOrigenId: 'w1', lines, boCarga };
    expect((await b.confirmar(payload, { fetchStockLive })).ok).toBe(true);
    expect(consultas).toEqual([{ CANA1: pedida }]);
  });

  it('la entrega descuenta de lo que quedó después de bajar', async () => {
    // Sin fecha: la baja lo toma como el más viejo y la entrega lo deja para el final.
    const sinFecha = pedido('09', [bo(30)], { createdAt: null });
    const b = armar({ pedidos: { sinFecha, nov: pedido('11', [bo(15)]) } });
    const r = await b.confirmar({ boCarga: carga([dec(10, 15)]) });
    expect(r.absorptions).toMatchObject([{ pedidoIdOrigen: 'sinFecha', qtyAntes: 25 }]);
    expect(b.lineas('sinFecha')).toEqual([['BO', 15]]);
    expect(b.lineas('nov')).toEqual([['cancelled', 0]]);
    expect(b.escriturasDe('sinFecha')).toHaveLength(1);
  });

  it('con saldo de reservas reserva lo entregado, no lo pedido', async () => {
    const saldo = {
      sku: 'CANA1',
      warehouse: 11,
      active: true,
      complete: true,
      reservedApp: 0,
      sapDeductedApp: 0,
    };
    const b = armar({
      config: { stock_reservation_ledger_control: { enabled: true } },
      saldos: { '11--CANA1': saldo },
    });
    expect((await b.confirmar({ boCarga: carga([dec(5, 50)]) })).ok).toBe(true);
    expect(b.estado.stock_reservation_ledger['11--CANA1'].reservedApp).toBe(5);
    expect(b.enBackorder()).toBe(50);
  });

  it('el registro dice quién, qué eligió y de dónde salió', async () => {
    const dic = pedido('12', [bo(4, {}, 'REEL1')]);
    const b = armar({ pedidos: { ...cuarentaYCinco(), dic } });
    const r = await b.confirmar({
      orderNumber: 801,
      boCarga: carga([dec(10, 20)], [{ sku: 'REEL1', q: 1, xVisto: 4 }]),
    });
    const deCana = { sku: 'CANA1', x: 45, y: 10, e: 10, q: 20 };
    const deReel = { sku: 'REEL1', x: 4, y: 0, e: 0, q: 1 };
    expect(b.registros('backorder_carga')).toEqual([
      {
        type: 'backorder_carga',
        userUid: 'vde-1',
        cardCode: 'C100',
        via: 'confirmacion',
        requestId: 'borrador-1',
        timestamp: AHORA,
        pedidoId: r.pedidoId,
        waitlistId: null,
        orderNumber: 801,
        cambios: [
          { ...deCana, quitado: [{ pedidoId: 'nov', unidades: 15 }] },
          { ...deReel, quitado: [{ pedidoId: 'dic', unidades: 3 }] },
        ],
        // Lo que lee el panel de auditoría.
        action: 'backorder_carga',
        entityType: 'pedidos',
        entityName: 'ORDEN 801',
        userEmail: 'vde@example.com',
        userRole: 'vendedor',
        details: {
          cliente: 'C100',
          productos: [
            'CANA1: tenía 45, pidió 10, entregar ahora 10, queda 20',
            'REEL1: tenía 4, pidió 0, entregar ahora 0, queda 1',
          ],
        },
      },
    ]);
    expect(b.enBackorder('REEL1')).toBe(1);
  });

  it.each([
    ['cambió el backorder', [dec(0, 20, 40)]],
    ['no alcanza el stock', [dec(10, 20)]],
    ['un SKU ya no está en backorder', [dec(0, 20), dec(0, 1, 2, 'OTRO')]],
  ])('%s mientras decidía: no guarda y manda los números nuevos', async (_n, decisiones) => {
    const b = armar({ stock: { CANA1: 8 } });
    const antes = foto(b);
    expect(await b.confirmar({ boCarga: carga(decisiones) })).toMatchObject({
      errorCode: 'BO_DECISION_STALE',
      data: { repetidos: [{ x: 45, libre: 8 }] },
    });
    expect(foto(b)).toBe(antes);
  });

  it('si el pedido se rechaza por otro motivo, el backorder no cambia', async () => {
    const b = armar();
    const antes = foto(b);
    const fetchStockLive = async () => ({
      ok: true,
      skusLive: ['CANA1'],
      fisicoDep11: { CANA1: 3 },
    });
    const r = await b.confirmar({ boCarga: carga([dec(10, 20)]) }, { fetchStockLive });
    expect(r).toMatchObject({
      errorCode: 'STOCK_CHANGED',
      data: { diff: [{ pediste: 10, podesLlevar: 3, aBackOrder: 7 }] },
    });
    expect(foto(b)).toBe(antes);
    expect(b.registros('backorder_carga')).toEqual([]);
  });
});

describe('permisos', () => {
  const ajenos = () => ({ sep: pedido('09', [bo(45)], { assignedVendorUid: 'vde-2' }) });
  const bajar = { boCarga: carga([dec(0, 20)]) };

  it('no baja pedidos de un cliente ajeno, aunque el envío diga otra cosa', async () => {
    const b = armar({ pedidos: ajenos() });
    const antes = foto(b);
    const mentira = { callerRole: 'admin', role: 'admin', assignedVendorUid: 'vde-2' };
    expect(await b.confirmar({ ...bajar, ...mentira })).toMatchObject({
      errorCode: 'BO_DECISION_INVALID',
      data: { puedeBajar: { CANA1: false } },
    });
    expect(foto(b)).toBe(antes);
    expect((await b.confirmar({ boCarga: carga([dec(0, 45)]) })).ok).toBe(true);
    expect(b.enBackorder()).toBe(45);
  });

  it.each([
    ['admin', 'adm-1', undefined],
    ['gerente', 'ger-1', undefined],
    ['admin', PACHI_UIDS[0], 'BO_DECISION_INVALID'],
    [undefined, 'sin-rol', 'BO_DECISION_INVALID'],
  ])('rol %s, usuario %s', async (callerRole, callerUid, errorCode) => {
    const b = armar({ pedidos: ajenos() });
    const r = await b.confirmar(bajar, { callerRole, callerUid });
    expect(r.errorCode).toBe(errorCode);
    expect(b.enBackorder()).toBe(errorCode ? 45 : 20);
  });

  it('interno: baja lo de su pareja; la entrega no descuenta pedidos de otra', async () => {
    const interno = { callerRole: 'interno', callerUid: 'vdi-1' };
    const b = armar();
    expect((await b.confirmar({ boCarga: carga([dec(10, 20)]) }, interno)).ok).toBe(true);
    expect(b.enBackorder()).toBe(20);

    const mezcla = armar({
      pedidos: {
        sep: pedido('09', [bo(30)], { assignedVendorUid: 'vde-2' }),
        nov: pedido('11', [bo(15)]),
      },
    });
    expect((await mezcla.confirmar(bajar, interno)).errorCode).toBe('BO_DECISION_INVALID');
    const r = await mezcla.confirmar({ boCarga: carga([dec(10, 35)]) }, interno);
    expect(r).toMatchObject({ ok: true, boAbsorbSkippedCount: 1 });
    expect(mezcla.lineas('sep')).toEqual([['BO', 30]]);
    expect(mezcla.lineas('nov')).toEqual([['BO', 5]]);
    expect(mezcla.escriturasDe('nov')).toHaveLength(1);
  });
});

describe('orden en espera ajena', () => {
  const ajena = { ownerUid: 'x', assignedVendorUid: 'vde-2' };
  const interno = { callerRole: 'interno', callerUid: 'vdi-1' };
  const conEspera = (opts) =>
    armar({ espera: { w1: enEspera([{ code: 'CANA1', qty: 10 }], ajena) }, ...opts });

  it.each([
    ['vendedor', 'exigir', undefined, {}, 'VENDEDOR_WAITLIST_FUERA_CLIENTE'],
    ['vendedor', 'pantalla', carga(), {}, 'VENDEDOR_WAITLIST_FUERA_CLIENTE'],
    ['vendedor', 'apagado', carga([dec(0, 20, 1)]), {}, 'VENDEDOR_WAITLIST_FUERA_CLIENTE'],
    ['interno', 'exigir', undefined, interno, 'INTERNO_FUERA_DE_PAREJA'],
    ['interno', 'pantalla', carga(), interno, 'INTERNO_FUERA_DE_PAREJA'],
  ])('%s, %s: se rechaza sin mostrar el backorder', async (_r, modo, boCarga, deps, errorCode) => {
    const b = conEspera({ modo });
    const antes = foto(b);
    const r = await b.confirmar({ waitlistOrigenId: 'w1', boCarga }, deps);
    expect(r).toMatchObject({ ok: false, errorCode, data: {} });
    expect(r.data).toEqual({});
    expect(foto(b)).toBe(antes);
  });

  it.each([
    ['vendedor', 'apagado', {}],
    ['vendedor', 'pantalla', {}],
    ['interno', 'apagado', interno],
  ])(
    '%s, %s sin decisiones: si además falta stock avisa eso primero, como hoy',
    async (_r, modo, deps) => {
      const b = conEspera({ modo, stock: { CANA1: 3 } });
      const r = await b.confirmar({ waitlistOrigenId: 'w1' }, deps);
      expect(r.errorCode).toBe('STOCK_CHANGED');
    }
  );
});

it('repetir un envío sin pedido responde igual aunque haya otra orden en espera', async () => {
  const b = armar();
  const payload = { boCarga: carga([dec(0, 20)]) };
  const r = await b.confirmar(payload);
  expect(r).toMatchObject({ ok: true, sinPedido: true });
  b.estado.revision_waitlist.w2 = enEspera([{ code: 'REEL1', qty: 1 }]);
  const despues = foto(b);
  expect(await b.confirmar(payload)).toEqual({ ...r, idempotentHit: true });
  expect(foto(b)).toBe(despues);
  expect((await b.confirmar({ ...payload, draftId: 'borrador-2' })).errorCode).toBe(
    'CLIENT_HAS_OPEN_WAITLIST'
  );
});

it('sin pedido: guarda el ajuste, cierra la espera y repetirlo no cambia nada', async () => {
  const b = armar({ espera: { w1: enEspera([{ code: 'CANA1', qty: 10 }]) } });
  const payload = { waitlistOrigenId: 'w1', boCarga: carga([dec(0, 20)]) };
  const r = await b.confirmar(payload);
  expect(r).toEqual({
    ok: true,
    pedidoId: null,
    sinPedido: true,
    servidorNowMs: AHORA.getTime(),
    commitAtIso: AT,
  });
  expect(b.nuevos()).toEqual([]);
  expect(b.lineas('sep')).toEqual([['BO', 20]]);
  expect(b.lineas('nov')).toEqual([['cancelled', 0]]);
  const orden = b.estado.revision_waitlist.w1;
  expect(orden).toMatchObject({
    stage: 'consumed',
    closedAt: AT,
    closedReason: 'ajuste-backorder-carga',
  });
  expect(orden).not.toHaveProperty('consumedByPedidoId');
  expect(b.estado.pedido_draft_locks['borrador-1']).toMatchObject({
    pedidoId: null,
    sinPedido: true,
  });
  expect(b.registros('backorder_carga')).toMatchObject([{ pedidoId: null, waitlistId: 'w1' }]);

  const despues = foto(b);
  expect(await b.confirmar(payload)).toEqual({ ...r, idempotentHit: true });
  expect(foto(b)).toBe(despues);
  expect(b.registros('backorder_carga')).toHaveLength(1);
  expect([b.escriturasDe('sep').length, b.escriturasDe('nov').length]).toEqual([1, 1]);
});

describe('orden en espera ya cerrada', () => {
  const YA = 'WAITLIST_YA_CERRADA';
  const conOrden = (extra, opts) =>
    armar({ espera: { w1: enEspera([{ code: 'CANA1', qty: 10 }], extra) }, ...opts });

  it.each([
    ['consumida', { stage: 'consumed' }, 'pantalla'],
    ['cerrada', { closedAt: AT }, 'pantalla'],
    ['cerrada, con la validación apagada en el servidor', { closedAt: AT }, 'apagado'],
  ])('%s: no la carga otra vez ni muestra el backorder', async (_q, extra, modo) => {
    const b = conOrden(extra, { modo });
    const antes = foto(b);
    const r = await b.confirmar({ waitlistOrigenId: 'w1', boCarga: carga() });
    expect(r).toMatchObject({ ok: false, errorCode: YA, data: {} });
    expect(r.data).toEqual({});
    expect(r.message).toMatch(/Pedidos/);
    expect(foto(b)).toBe(antes);
  });

  it('sin acceso a la orden, avisa eso y no que ya se cerró', async () => {
    const ajena = { ownerUid: 'otro', assignedVendorUid: 'otro', closedAt: AT };
    for (const modo of ['pantalla', 'apagado']) {
      const b = conOrden(ajena, { modo });
      const r = await b.confirmar({ waitlistOrigenId: 'w1', boCarga: carga() });
      expect(r.errorCode).toBe('VENDEDOR_WAITLIST_FUERA_CLIENTE');
    }
  });

  it('dos envíos distintos de la misma orden: entra uno; repetir el primero responde igual', async () => {
    const b = conOrden();
    const payload = { waitlistOrigenId: 'w1', boCarga: carga([dec(10, 35)]) };
    const r = await b.confirmar(payload);
    expect(r.ok).toBe(true);
    const despues = foto(b);
    expect((await b.confirmar({ ...payload, draftId: 'borrador-2' })).errorCode).toBe(YA);
    expect(await b.confirmar(payload)).toMatchObject({
      pedidoId: r.pedidoId,
      idempotentHit: true,
    });
    expect(foto(b)).toBe(despues);
    expect(b.nuevos()).toHaveLength(1);
  });

  it('sin boCarga, como hoy', async () => {
    const b = conOrden({ stage: 'consumed', closedAt: AT });
    expect((await b.confirmar({ waitlistOrigenId: 'w1' })).ok).toBe(true);
    expect(b.nuevos()).toHaveLength(1);
  });

  describe('y borrada', () => {
    /** La orden w1 se confirmó con boCarga y después el navegador la borró. */
    const procesada = async (payload, opts) => {
      const b = conOrden({}, opts);
      const r = await b.confirmar({ waitlistOrigenId: 'w1', ...payload });
      expect(r.ok).toBe(true);
      delete b.estado.revision_waitlist.w1;
      return { b, r };
    };
    const generar = {
      origen: 'manual_backorder',
      linesPrebuilt: [bo(10)],
      boCarga: carga([dec(0, 55)]),
    };
    const confirmar = { boCarga: carga([dec(10, 35)]) };

    it.each([
      ['confirmar', confirmar],
      ['Generar Backorder', generar],
    ])(
      '%s: otro equipo no la carga de nuevo; el mismo envío responde igual',
      async (_q, payload) => {
        const { b, r } = await procesada(payload);
        expect(b.estado.pedido_draft_locks.orden_w1).toEqual({
          tipo: 'orden_procesada',
          waitlistId: 'w1',
          pedidoId: r.pedidoId,
          draftId: 'borrador-1',
          createdAt: AT,
        });
        const despues = foto(b);
        for (const otro of [confirmar, generar]) {
          const rechazo = await b.confirmar({
            waitlistOrigenId: 'w1',
            ...otro,
            draftId: 'borrador-2',
          });
          expect(rechazo).toMatchObject({ ok: false, errorCode: YA });
          expect(rechazo.data).toEqual({});
        }
        expect(await b.confirmar({ waitlistOrigenId: 'w1', ...payload })).toMatchObject({
          pedidoId: r.pedidoId,
          idempotentHit: true,
        });
        expect(foto(b)).toBe(despues);
        expect(b.nuevos()).toHaveLength(1);
      }
    );

    it('sin pedido también deja la marca, y repetirlo responde igual', async () => {
      const payload = { boCarga: carga([dec(0, 20)]) };
      const { b } = await procesada(payload);
      expect(b.estado.pedido_draft_locks.orden_w1).toMatchObject({ pedidoId: null });
      const otro = { waitlistOrigenId: 'w1', boCarga: carga(), draftId: 'borrador-2' };
      expect((await b.confirmar(otro)).errorCode).toBe(YA);
      expect(await b.confirmar({ waitlistOrigenId: 'w1', ...payload })).toMatchObject({
        sinPedido: true,
        idempotentHit: true,
      });
    });

    it('la marca de una orden que quedó vacía al cargar en espera también vale', async () => {
      const b = armar({ modo: 'apagado' });
      b.estado.pedido_draft_locks = {
        orden_w1: { tipo: 'orden_procesada', waitlistId: 'w1', pedidoId: null, requestId: 'req-1' },
      };
      const r = await b.confirmar({ waitlistOrigenId: 'w1', boCarga: carga() });
      expect(r.errorCode).toBe(YA);
    });

    it('sin boCarga, como hoy: no lee ni escribe la marca', async () => {
      const { b } = await procesada(confirmar);
      const marcaAntes = JSON.stringify(b.estado.pedido_draft_locks.orden_w1);
      b.lecturas.length = 0;
      const r = await b.confirmar({ waitlistOrigenId: 'w1', draftId: 'borrador-2' });
      expect(r.ok).toBe(true);
      expect(b.nuevos()).toHaveLength(2);
      expect(b.lecturas).not.toContain('pedido_draft_locks/orden_w1');
      expect(JSON.stringify(b.estado.pedido_draft_locks.orden_w1)).toBe(marcaAntes);

      const sola = conOrden();
      expect((await sola.confirmar({ waitlistOrigenId: 'w1' })).ok).toBe(true);
      expect(Object.keys(sola.estado.pedido_draft_locks)).toEqual(['borrador-1']);
    });

    it('sin orden ni marca, como hoy: confirma y no deja marca', async () => {
      const b = armar();
      const r = await b.confirmar({ waitlistOrigenId: 'w1', ...confirmar });
      expect(r.ok).toBe(true);
      expect(Object.keys(b.estado.pedido_draft_locks)).toEqual(['borrador-1']);
    });
  });

  it.each(['orden_w1', 'espera_req-00000001'])(
    'un borrador %s no puede leer ni pisar una marca',
    async (draftId) => {
      const b = armar();
      b.estado.pedido_draft_locks = { [draftId]: { sinPedido: true } };
      const antes = foto(b);
      const r = await b.confirmar({ draftId, boCarga: carga([dec(10, 35)]) });
      expect(r).toMatchObject({ errorCode: 'VALIDATION_ERROR', data: { field: 'draftId' } });
      expect(foto(b)).toBe(antes);
      // Tampoco sin boCarga: ninguna app arma esos ids.
      expect((await b.confirmar({ draftId })).errorCode).toBe('VALIDATION_ERROR');
    }
  );
});

describe('el mismo producto en varios renglones', () => {
  const enBo = (b) =>
    b
      .nuevos()
      .flatMap((p) => p.lines)
      .filter((l) => l.state === 'BO')
      .reduce((s, l) => s + l.qty, 0);

  it.each([
    ['3 + 7, como los parte el navegador', [3, 7], 3, 3, 52],
    ['dos iguales con stock para los dos', [5, 5], 50, 10, 45],
    ['todo en el primero', [8, 2], 8, 8, 47],
    ['no entregar nada', [4, 6], 50, 0, 55],
  ])('%s: confirma lo elegido una sola vez', async (_q, qtys, libre, e, q) => {
    const b = armar({ stock: { CANA1: libre } });
    const r = await b.confirmar({
      lines: qtys.map((n) => cana(n)),
      boCarga: carga([dec(e, q)]),
    });
    expect(r.ok).toBe(true);
    expect(confirmadas(b)).toBe(e);
    expect(b.enBackorder()).toBe(q);
  });

  it('si el stock ya no alcanza, entre los dos no pasan de lo libre y nada se pierde', async () => {
    // 8 físicas, 3 en un pedido confirmado de otro cliente: quedan 5.
    const ajeno = pedido('12', [linea('CANA1', 'confirmed', 3)], {
      clientCardCode: 'C200',
      confirmedAt: AT,
    });
    for (const qtys of [
      [5, 5],
      [8, 2],
      [2, 8],
    ]) {
      const b = armar({ pedidos: { ...cuarentaYCinco(), ajeno }, stock: { CANA1: 8 } });
      const payload = { lines: qtys.map((n) => cana(n)), boCarga: carga([dec(8, 47)]) };
      expect(await b.confirmar(payload)).toMatchObject({ ok: false, errorCode: 'STOCK_CHANGED' });
      expect((await b.confirmar({ ...payload, autoAcceptStockChange: true })).ok).toBe(true);
      expect(confirmadas(b)).toBe(5);
      expect(b.enBackorder()).toBe(50); // 55 en total menos las 5 entregadas
    }
  });

  // 8 físicas: 5 asignadas a este cliente y 3 libres.
  const conAsignado = (lines, e, q) => {
    const b = armar({
      pedidos: { sep: pedido('09', [asig(5), bo(30)]), nov: pedido('11', [bo(15)]) },
      espera: { w1: enEspera([{ code: 'CANA1', qty: 15, asigRefs: [ref(5)] }]) },
      stock: { CANA1: 8 },
    });
    const payload = {
      origen: 'cpst',
      waitlistOrigenId: 'w1',
      lines,
      boCarga: carga([dec(e, q)]),
    };
    return { b, payload };
  };
  it.each([
    ['primero lo asignado', [deAsignado(5, [ref(5)]), cana(10)]],
    ['primero lo suelto', [cana(10), deAsignado(5, [ref(5)])]],
    ['lo asignado con sueltas, y más sueltas', [deAsignado(9, [ref(5)]), cana(6)]],
    ['sueltas, y lo asignado con sueltas', [cana(6), deAsignado(9, [ref(5)])]],
    ['sueltas repartidas en tres', [cana(2), deAsignado(5, [ref(5)]), cana(8)]],
  ])('asignado y suelto, %s: 5 asignadas + 3 elegidas', async (_q, lines) => {
    const { b, payload } = conAsignado(structuredClone(lines), 3, 52);
    expect(await b.confirmar(payload)).toMatchObject({ ok: true, boAbsorbedTotal: 0 });
    expect(confirmadas(b)).toBe(8);
    expect(b.enBackorder()).toBe(52);
    expect(b.lineas('sep')[0]).toEqual(['cancelled', 0]);
  });

  it('bajar lo viejo y entregar: el descuento se hace una sola vez', async () => {
    const { b, payload } = conAsignado([deAsignado(5, [ref(5)]), cana(4), cana(6)], 3, 20);
    expect((await b.confirmar(payload)).ok).toBe(true);
    expect(confirmadas(b)).toBe(8);
    expect(b.enBackorder()).toBe(20);
    expect(enBo(b)).toBe(0);
    expect(b.escriturasDe('sep')).toHaveLength(1);
  });

  it('la pantalla y la confirmación usan el mismo libre, una vez por producto', async () => {
    const b = armar({
      pedidos: { ...cuarentaYCinco(), ajeno: pedido('08', [asig(4)], { clientCardCode: 'C200' }) },
      stock: { CANA1: 10 },
      config: { stock_snapshot_app: { asigBySkuApp: { CANA1: 4 } } },
    });
    const lines = [cana(4), cana(6)];
    const r = await b.confirmar({ lines, boCarga: carga() });
    expect(r.data.repetidos).toMatchObject([{ sku: 'CANA1', y: 10, libre: 6 }]);
    const pasado = await b.confirmar({ lines, boCarga: carga([dec(7, 48)]) });
    expect(pasado.errorCode).toBe('BO_DECISION_STALE');
    expect((await b.confirmar({ lines, boCarga: carga([dec(6, 49)]) })).ok).toBe(true);
    expect(confirmadas(b)).toBe(6);
  });

  it.each([
    ['sueltas', { waitlistOrigenId: 'w1', lines: [cana(3), cana(7)] }],
    [
      'con asignado',
      {
        origen: 'cpst',
        waitlistOrigenId: 'w1',
        autoAcceptStockChange: true,
        lines: [deAsignado(5, [ref(5)]), cana(10)],
      },
    ],
  ])('apagado, %s: igual con o sin boCarga, sin pasar del stock', async (_q, payload) => {
    const resultados = [];
    for (const boCarga of [undefined, carga()]) {
      const { b } = conAsignado([], 0, 0);
      b.estado.app_config.backorder_carga.modo = 'apagado';
      const r = await b.confirmar({
        autoAcceptStockChange: true,
        ...structuredClone(payload),
        boCarga,
      });
      expect(r.ok).toBe(true);
      resultados.push([confirmadas(b), b.enBackorder(), b.lineas('sep'), b.lineas('nov')]);
    }
    expect(resultados[1]).toEqual(resultados[0]);
    expect(resultados[0][0]).toBe(payload.origen === 'cpst' ? 8 : 3);
  });
});

describe('reintentos', () => {
  it('si otro intento terminó sin pedido mientras este reintentaba, lo dice', async () => {
    const b = armar();
    b.contencion.fallas = 1;
    b.contencion.alFallar = () => {
      b.estado.pedido_draft_locks = { 'borrador-1': { pedidoId: null, sinPedido: true } };
    };
    expect(await b.confirmar({ boCarga: carga([dec(0, 20)]) })).toEqual({
      ok: true,
      pedidoId: null,
      sinPedido: true,
      idempotentHit: true,
      servidorNowMs: AHORA.getTime(),
      commitAtIso: AT,
    });
    expect(b.nuevos()).toEqual([]);
  });

  it('el mismo borrador dos veces ajusta una sola vez', async () => {
    const b = armar();
    const payload = { boCarga: carga([dec(10, 20)]) };
    const r = await b.confirmar(payload);
    const despues = foto(b);
    expect(await b.confirmar(payload)).toMatchObject({ pedidoId: r.pedidoId, idempotentHit: true });
    expect(foto(b)).toBe(despues);
    expect(b.enBackorder()).toBe(20);
  });

  describe.each([0, 1, 2])('asignación que volvió a backorder, %i fallas', (fallas) => {
    const revertida = { asigRevertidaReason: 'asig_sin_stock_revertida_a_bo' };
    const preparada = (stock) =>
      armar({
        modo: 'exigir',
        pedidos: {
          sep: pedido('09', [bo(5, revertida), bo(30), asig(4)]),
          nov: pedido('11', [bo(15)]),
        },
        espera: { w1: enEspera([{ code: 'CANA1', qty: 15, asigRefs: [ref(5)] }]) },
        stock: { CANA1: stock },
      });
    // X = 5 devueltas + 30 + 15 = 50; Y = 10 sueltas. Se eligen 8 + 42: bajan 10.
    const payload = () => ({
      origen: 'cpst',
      waitlistOrigenId: 'w1',
      lines: [deAsignado(15, [ref(5)])],
      boCarga: carga([dec(8, 42, 50)]),
    });
    /** Una sola escritura por pedido, la ref caída anotada una vez y las 4 asignadas intactas. */
    const sinRepetir = (b, qty) => {
      expect(b.lineas('sep')[2]).toEqual(['ASIG', 4]);
      expect(b.escriturasDe('sep')).toHaveLength(1);
      expect(b.nuevos()).toHaveLength(1);
      expect(b.nuevos()[0].lines).toMatchObject([{ qty, asigRefs: [ref(5)] }]);
      expect(b.registros('asig_ref_healed')).toMatchObject([{ totalHealed: 1 }]);
    };

    it('alcanza el stock: entrega y deja justo lo elegido, sin avisar', async () => {
      // 14 físicas - 4 que siguen asignadas = 10 libres: alcanzan para las 8.
      const b = preparada(14);
      b.contencion.fallas = fallas;
      expect(await b.confirmar(payload())).toMatchObject({ ok: true, boAbsorbedTotal: 8 });
      // 8 elegidas: las 5 devueltas no se suman, ya estaban en los 50.
      expect(confirmadas(b)).toBe(8);
      // 50 - 8 entregadas = 42, lo elegido.
      expect(b.enBackorder()).toBe(42);
      sinRepetir(b, 8);
    });

    it('no alcanza el stock: avisa, y confirma solo lo que hay', async () => {
      // 9 físicas - 4 que siguen asignadas = 5 libres: faltan 3 de las 8.
      const b = preparada(9);
      const antes = foto(b);
      expect(await b.confirmar(payload())).toMatchObject({ ok: false, errorCode: 'STOCK_CHANGED' });
      expect(foto(b)).toBe(antes);

      b.contencion.fallas = fallas;
      const r = await b.confirmar({ ...payload(), autoAcceptStockChange: true });
      expect(r).toMatchObject({ ok: true, boAbsorbedTotal: 5 });
      // Las 5 libres.
      expect(confirmadas(b)).toBe(5);
      // 42 elegidas + 3 que no alcanzaron = 45.
      expect(b.enBackorder()).toBe(45);
      sinRepetir(b, 5);
    });
  });
});

describe('registro de refs corregidas', () => {
  const revertida = { asigRevertidaReason: 'asig_sin_stock_revertida_a_bo' };
  const deReel = { pedidoId: 'sep', lineIndex: 1, sku: 'REEL1', qtyAsignada: 5 };
  const dosCorregidas = () => ({
    b: armar({
      modo: 'apagado',
      pedidos: { sep: pedido('09', [bo(5, revertida), bo(5, revertida, 'REEL1')]) },
      espera: { w1: enEspera([]) },
      stock: { CANA1: 50, REEL1: 50 },
    }),
    payload: {
      origen: 'cpst',
      waitlistOrigenId: 'w1',
      lines: [deAsignado(8, [ref(5)]), { ...deAsignado(5, [deReel]), sku: 'REEL1' }],
      boCarga: carga([dec(3, 2, 5)]),
    },
  });

  it.each([0, 1, 2])('%i fallas: una entrada por ref, decidida o no', async (fallas) => {
    const { b, payload } = dosCorregidas();
    b.contencion.fallas = fallas;
    expect((await b.confirmar(payload)).ok).toBe(true);
    const registros = b.registros('asig_ref_healed');
    expect(registros).toHaveLength(1);
    expect(registros[0].totalHealed).toBe(2);
    expect(registros[0].events.map((e) => e.sku).sort()).toEqual(['CANA1', 'REEL1']);
  });

  it('si al reintentar la ref decidida volvió a valer, no queda como corregida', async () => {
    const { b, payload } = dosCorregidas();
    b.contencion.fallas = 1;
    b.contencion.alFallar = () => {
      b.estado.pedidos.sep.lines[0] = asig(5);
      b.estado.pedidos.nov = pedido('11', [bo(5)]);
    };
    expect((await b.confirmar(payload)).ok).toBe(true);
    expect(b.registros('asig_ref_healed')[0].events.map((e) => e.sku)).toEqual(['REEL1']);
  });
});

it('una ref a una línea en backorder se sigue rechazando aunque la decisión la cierre', async () => {
  const b = armar({
    pedidos: { sep: pedido('09', [bo(45)]) },
    espera: { w1: enEspera([{ code: 'CANA1', qty: 15, asigRefs: [ref(5)] }]) },
  });
  const antes = foto(b);
  const r = await b.confirmar({
    origen: 'cpst',
    waitlistOrigenId: 'w1',
    lines: [deAsignado(15, [ref(5)])],
    boCarga: carga([dec(0, 0)]),
  });
  expect(r).toMatchObject({ errorCode: 'ASIG_REF_INVALID', data: { reason: 'STATE_MISMATCH' } });
  expect(foto(b)).toBe(antes);
});

it('otros: baja el backorder de un SKU que en el pedido viene todo asignado', async () => {
  const b = armar({
    pedidos: { sep: pedido('09', [asig(5), bo(45)]) },
    espera: { w1: enEspera([{ code: 'CANA1', qty: 5, asigRefs: [ref(5)] }]) },
  });
  const r = await b.confirmar({
    origen: 'cpst',
    waitlistOrigenId: 'w1',
    lines: [deAsignado(5, [ref(5)])],
    boCarga: carga([], [{ sku: 'CANA1', q: 12, xVisto: 45 }]),
  });
  expect(r.ok).toBe(true);
  expect(confirmadas(b)).toBe(5);
  expect(b.lineas('sep')).toEqual([
    ['cancelled', 0],
    ['BO', 12],
  ]);
  expect(b.escriturasDe('sep')).toHaveLength(1);
});

describe('generar backorder', () => {
  const generar = (linesPrebuilt, boCarga, extra = {}) => ({
    origen: 'manual_backorder',
    linesPrebuilt,
    boCarga,
    ...extra,
  });

  it('acepta las líneas ya recortadas a lo nuevo', async () => {
    const b = armar();
    const lineas = [linea('CANA1', 'ASIG', 4), bo(6)];
    expect((await b.confirmar(generar(lineas, carga([dec(0, 55)])))).ok).toBe(true);
    expect(b.nuevos()[0].lines.map((l) => [l.state, l.qty])).toEqual([
      ['ASIG', 4],
      ['BO', 6],
    ]);
    expect(b.enBackorder()).toBe(51);
    expect(b.registros('backorder_carga')).toMatchObject([{ via: 'generar_backorder' }]);
  });

  it.each([
    ['suman de más', [bo(11)]],
    ['suman de menos', [bo(9)]],
    ['tienen otro pendiente', [bo(10, { qtyOpen: 12 })]],
    ['no traen el SKU', [bo(3, {}, 'REEL1')]],
  ])('si las líneas %s hay que volver a decidir', async (_n, lineas) => {
    const b = armar();
    const antes = foto(b);
    const r = await b.confirmar(generar(lineas, carga([dec(0, 55)])));
    expect(r).toMatchObject({ errorCode: 'BO_DECISION_STALE', data: { skus: ['CANA1'] } });
    expect(foto(b)).toBe(antes);
  });

  it('no entrega: cualquier cantidad a entregar es inválida', async () => {
    const b = armar({ stock: { CANA1: 0 } });
    const r = await b.confirmar(generar([bo(10)], carga([dec(1, 54)])));
    expect(r).toMatchObject({ errorCode: 'BO_DECISION_INVALID', data: { skus: ['CANA1'] } });
  });

  it('sin líneas solo si todo lo pedido se decidió y no queda nada nuevo', async () => {
    const b = armar();
    const todo = carga([dec(0, 20)]);
    const antes = foto(b);
    const codigo = async (...a) => (await b.confirmar(generar([], ...a))).errorCode;
    expect(await codigo(undefined)).toBe('VALIDATION_ERROR');
    expect(await codigo(todo, { lines: [cana(10), reel(2)] })).toBe('VALIDATION_ERROR');
    expect(await codigo(carga([dec(0, 50)]))).toBe('BO_DECISION_STALE');
    expect(foto(b)).toBe(antes);
    expect(await b.confirmar(generar([], todo))).toMatchObject({ ok: true, sinPedido: true });
    expect(b.nuevos()).toEqual([]);
    expect(b.enBackorder()).toBe(20);
  });
});

it('una carga marcada en rojo sin revisar se sigue rechazando', async () => {
  const r = await armar().confirmar({
    lines: [cana(10, { boEntryResolved: null, boEntryPrevio: 45 })],
    boCarga: carga([dec(0, 20)]),
  });
  expect(r.errorCode).toBe('UNRESOLVED_BO_ENTRY_ROWS');
});

describe('no reservar ni confirmar más que el stock', () => {
  const armada = (state, n, extra = {}) =>
    linea('CANA1', state, n, {
      manualBackorder: true,
      precio: 100,
      asigAt: state === 'ASIG' ? AT : null,
      ...(state === 'ASIG' && { asigReserva: true, asigCliTipo: 'manual-backorder' }),
      ...extra,
    });
  const suma = (b, state) =>
    b
      .nuevos()
      .flatMap((p) => p.lines)
      .filter((l) => l.state === state)
      .reduce((s, l) => s + l.qtyOpen, 0);
  const generar = (linesPrebuilt, boCarga) => ({
    origen: 'manual_backorder',
    lines: linesPrebuilt.map((l) => cana(l.qty)),
    linesPrebuilt,
    boCarga,
  });

  it.each([
    ['dos renglones medidos contra el mismo stock', [5, 5], 6, 6, 4],
    ['el primero se lleva todo', [6, 4], 6, 6, 4],
    ['alcanza para los dos', [5, 5], 10, 10, 0],
    ['sin stock', [5, 5], 0, 0, 10],
  ])('Generar Backorder, %s', async (_q, qtys, libre, reservadas, resto) => {
    const b = armar({ stock: { CANA1: libre } });
    const r = await b.confirmar(
      generar(
        qtys.map((n) => armada('ASIG', n)),
        carga([dec(0, 55)])
      )
    );
    expect(r.ok).toBe(true);
    expect([suma(b, 'ASIG'), suma(b, 'BO')]).toEqual([reservadas, resto]);
    const enBo = b.nuevos()[0].lines.filter((l) => l.state === 'BO');
    for (const l of enBo) {
      expect(l).toMatchObject({ asigAt: null, manualBackorder: true, precio: 100 });
      expect(l).not.toHaveProperty('asigReserva');
      expect(l).not.toHaveProperty('asigCliTipo');
    }
    expect(r.lines.reduce((s, l) => s + l.qtyConfirmed, 0)).toBe(reservadas);
    expect(r.lines.reduce((s, l) => s + l.qtyBO, 0)).toBe(resto);
  });

  it('Generar Backorder sin boCarga, como hoy', async () => {
    const b = armar({ stock: { CANA1: 6 } });
    expect((await b.confirmar(generar([armada('ASIG', 5), armada('ASIG', 5)]))).ok).toBe(true);
    expect([suma(b, 'ASIG'), suma(b, 'BO')]).toEqual([10, 0]);
  });

  // 15 físicas: 5 asignadas que se entregan y 5 en otro pedido confirmado del mismo cliente.
  it.each([
    ['en un renglón', [deAsignado(15, [ref(5)])]],
    ['en dos', [deAsignado(9, [ref(5)]), cana(6)]],
  ])('lo confirmado en otro pedido del cliente no se entrega dos veces, %s', async (_q, lines) => {
    const b = armar({
      pedidos: {
        sep: pedido('09', [asig(5), bo(45)]),
        dic: pedido('12', [linea('CANA1', 'confirmed', 5)], { confirmedAt: AT }),
      },
      espera: { w1: enEspera([{ code: 'CANA1', qty: 15, asigRefs: [ref(5)] }]) },
      stock: { CANA1: 15 },
    });
    const r = await b.confirmar({
      origen: 'cpst',
      waitlistOrigenId: 'w1',
      lines,
      boCarga: carga([dec(10, 45)]),
      autoAcceptStockChange: true,
    });
    expect(r.ok).toBe(true);
    expect(confirmadas(b)).toBe(10); // 5 asignadas + 5 libres
    expect(b.enBackorder()).toBe(50);
  });

  describe('reserva propia sin backorder viejo del producto', () => {
    const transito = (n) => asig(n, { enTransito: true, asigAtTransito: AT });
    const confirmado = (n, extra = {}) =>
      pedido('12', [linea('CANA1', 'confirmed', n)], { confirmedAt: AT, ...extra });
    /** Confirma `lines` con 10 físicas; `sep` tiene lo asignado y `otro` lo ya confirmado. */
    const probar = async ({
      lines,
      sep = [asig(5)],
      cerrado = null,
      otro = confirmado(5),
      boCarga = carga(),
      ...opts
    }) => {
      const b = armar({
        pedidos: { sep: pedido('09', sep, { closedAt: cerrado }), otro },
        espera: { w1: enEspera([{ code: 'CANA1', qty: 10, asigRefs: [ref(5)] }]) },
        stock: { CANA1: 10 },
        ...opts,
      });
      const r = await b.confirmar({
        origen: 'cpst',
        waitlistOrigenId: 'w1',
        lines,
        boCarga,
        autoAcceptStockChange: true,
      });
      return { b, r };
    };
    const resultado = (b) => [confirmadas(b), suma(b, 'BO')];
    const refA = (lineIndex, n) => ({ ...ref(n), lineIndex });

    it.each([
      ['un renglón de 10', [deAsignado(10, [ref(5)])]],
      ['lo asignado y lo suelto aparte', [deAsignado(5, [ref(5)]), cana(5)]],
      ['lo suelto primero', [cana(5), deAsignado(5, [ref(5)])]],
    ])('%s: entrega las 5 asignadas, no las ya confirmadas', async (_q, lines) => {
      const { b, r } = await probar({ lines });
      expect(r.ok).toBe(true);
      expect(resultado(b)).toEqual([5, 5]);
    });

    it('dos renglones asignados: cada uno usa lo suyo, ni se prestan ni se duplica', async () => {
      const { b, r } = await probar({
        sep: [asig(3), asig(2)],
        lines: [deAsignado(6, [refA(0, 3)]), deAsignado(4, [refA(1, 2)])],
      });
      expect(r.lines.map((l) => l.qtyConfirmed)).toEqual([3, 2]);
      expect(resultado(b)).toEqual([5, 5]);
    });

    it('dos renglones con la misma asignación: se rechaza', async () => {
      const { b, r } = await probar({ lines: [deAsignado(5, [ref(5)]), deAsignado(5, [ref(5)])] });
      expect(r).toMatchObject({ ok: false, errorCode: 'ASIG_REF_INVALID' });
      expect(b.nuevos()).toEqual([]);
    });

    it('la referencia pide más de lo que queda asignado: se rechaza', async () => {
      const { b, r } = await probar({
        sep: [asig(3)],
        otro: confirmado(7),
        lines: [deAsignado(10, [ref(5)])],
      });
      expect(r).toMatchObject({ ok: false, errorCode: 'ASIG_REF_INVALID' });
      expect(b.nuevos()).toEqual([]);
    });

    const anulada = (closedReason) => linea('CANA1', 'cancelled', 5, { qtyOpen: 0, closedReason });
    // 10 físicas, 5 confirmadas en otro pedido del cliente: quedan 5 para entregar.
    it.each([
      ['consumida por otro pedido', [anulada('waitlist-confirm')]],
      ['rechazada', [anulada('cliente_rechazo_cpst')]],
      ['vencida', [asig(5, { asigAt: '2026-12-01T00:00:00.000Z' })]],
      // Sin qtyOpen no reserva en ningún cálculo: esas unidades ya cuentan como libres.
      ['vieja, sin qtyOpen', [{ code: 'CANA1', state: 'ASIG', qty: 5, asigAt: AT }]],
    ])('asignación %s: no usa lo confirmado en otro pedido', async (_q, sep) => {
      const { b, r } = await probar({ sep, lines: [deAsignado(10, [ref(5)])] });
      expect(r.ok).toBe(true);
      expect(resultado(b)).toEqual([5, 5]);
    });

    it('asignación de un pedido cerrado: entrega solo lo libre', async () => {
      const { b, r } = await probar({ cerrado: AT, lines: [deAsignado(10, [ref(5)])] });
      expect(r.ok).toBe(true);
      expect(resultado(b)).toEqual([5, 5]);
    });

    // Se asignaron 5 y 2 volvieron a backorder: quedan 3 asignadas y 2 libres.
    const reducida = () => [
      asig(3),
      bo(2, { splitFromLineIndex: 0, asigRevertidaReason: 'asig_sin_stock_revertida_a_bo' }),
    ];
    it.each([
      ['un renglón', [deAsignado(10, [ref(5)])], carga([dec(5, 2, 2)])],
      ['dos con la misma', [deAsignado(5, [ref(5)]), deAsignado(5, [ref(5)])], carga()],
    ])('asignación reducida, %s: vale una vez lo que queda', async (_q, lines, boCarga) => {
      const { b, r } = await probar({ sep: reducida(), lines, boCarga });
      expect(r.ok).toBe(true);
      expect(confirmadas(b)).toBe(5);
    });

    it('asignación partida: vale la línea que la reemplaza', async () => {
      const vieja = linea('CANA1', 'cancelled', 5, { qtyOpen: 0, splitFromLineIndex: 0 });
      const { b, r } = await probar({
        sep: [vieja, asig(5, { splitFromLineIndex: 0 })],
        lines: [deAsignado(5, [ref(5)])],
      });
      expect(r.ok).toBe(true);
      expect(resultado(b)).toEqual([5, 0]);
      expect(b.lineas('sep')[1]).toEqual(['cancelled', 0]);
    });

    it('en tránsito: no entrega lo físico reservado para otro', async () => {
      for (const otro of [confirmado(10), confirmado(10, { clientCardCode: 'C200' })]) {
        const { b, r } = await probar({
          sep: [transito(5)],
          otro,
          lines: [deAsignado(5, [ref(5)])],
        });
        expect(r.ok).toBe(true);
        expect(resultado(b)).toEqual([0, 5]);
      }
    });

    it('en tránsito, con físico libre: lo entrega', async () => {
      const { b, r } = await probar({ sep: [transito(5)], lines: [deAsignado(5, [ref(5)])] });
      expect(r.ok).toBe(true);
      expect(resultado(b)).toEqual([5, 0]);
    });

    const saldo = (warehouse, reservedApp) => ({
      sku: 'CANA1',
      warehouse,
      active: true,
      complete: true,
      reservedApp,
      sapDeductedApp: 0,
    });
    const conSaldos = (en11, en12) => ({
      config: { stock_reservation_ledger_control: { enabled: true } },
      saldos: { '11--CANA1': saldo(11, en11), '12--CANA1': saldo(12, en12) },
    });
    it.each([
      ['un renglón', [asig(5)], [deAsignado(10, [ref(5)])]],
      [
        'dos renglones',
        [asig(3), asig(2)],
        [deAsignado(6, [refA(0, 3)]), deAsignado(4, [refA(1, 2)])],
      ],
    ])('con el saldo de reservas encendido, %s', async (_q, sep, lines) => {
      const { b, r } = await probar({ sep, lines, ...conSaldos(10, 0) });
      expect(r.ok).toBe(true);
      expect(resultado(b)).toEqual([5, 5]);
      expect(b.estado.stock_reservation_ledger['11--CANA1'].reservedApp).toBe(10);
    });

    it('con el saldo encendido y en tránsito, sin físico libre: se rechaza, no se guarda', async () => {
      const { b, r } = await probar({
        sep: [transito(5)],
        otro: confirmado(10),
        lines: [deAsignado(5, [ref(5)])],
        ...conSaldos(10, 5),
      });
      expect(r).toMatchObject({ ok: false, errorCode: 'STOCK_RESERVATION_EXCEEDED' });
      expect(b.nuevos()).toEqual([]);
    });

    it('sin boCarga, como hoy', async () => {
      const b = armar({
        pedidos: { sep: pedido('09', [asig(5)]), otro: confirmado(5) },
        espera: { w1: enEspera([]) },
        stock: { CANA1: 10 },
      });
      await b.confirmar({
        origen: 'cpst',
        waitlistOrigenId: 'w1',
        lines: [deAsignado(10, [ref(5)])],
      });
      expect(resultado(b)).toEqual([10, 0]);
    });
  });
});

describe('una asignación que volvió a backorder no se duplica', () => {
  const revertida = { asigRevertidaReason: 'asig_sin_stock_revertida_a_bo' };
  const enParte = () => [asig(3), bo(2, { ...revertida, splitFromLineIndex: 0 })];
  const entera = () => [bo(5, revertida)];
  const suelta = (n) => cana(n);
  async function probar({ sep, stock, lines = [deAsignado(5, [ref(5)])], otros = {}, ...resto }) {
    const { modo = 'apagado', boCarga, fallas = 0 } = resto;
    const b = armar({
      modo,
      pedidos: { sep: pedido('09', sep), ...otros },
      espera: { w1: enEspera([]) },
      stock: { CANA1: stock },
    });
    b.contencion.fallas = fallas;
    const r = await b.confirmar({
      origen: 'cpst',
      waitlistOrigenId: 'w1',
      autoAcceptStockChange: true,
      lines,
      ...(boCarga && { boCarga }),
    });
    expect(r.ok).toBe(true);
    return { b, r, final: [confirmadas(b), b.enBackorder()] };
  }

  describe.each([
    ['apagado', undefined],
    ['pantalla', undefined],
    ['pantalla', carga()],
    ['exigir', carga()],
  ])('%s, boCarga %j', (modo, boCarga) => {
    it.each([
      ['volvieron 2 de 5, stock 3', enParte, 3, [3, 2]],
      ['volvieron las 5, sin stock', entera, 0, [0, 5]],
      ['volvieron las 5, stock 3', entera, 3, [3, 2]],
    ])('%s: quedan las 5 pedidas', async (_n, sep, stock, final) => {
      for (const fallas of [0, 2]) {
        const r = await probar({ sep: sep(), stock, modo, boCarga, fallas });
        expect(r.final).toEqual(final);
      }
    });
  });

  it('destildada por un administrador: también vuelve al backorder', async () => {
    const sep = [bo(5, { asigRevertidaReason: 'asig_destildada_por_admin' })];
    expect((await probar({ sep, stock: 0 })).final).toEqual([0, 5]);
  });

  it('partida y la gemela reducida: cuenta lo que volvió', async () => {
    const vieja = linea('CANA1', 'cancelled', 5, { qtyOpen: 0, splitFromLineIndex: 0 });
    const gemela = asig(3, { splitFromLineIndex: 0 });
    const sep = [vieja, gemela, bo(2, { ...revertida, splitFromLineIndex: 1 })];
    expect((await probar({ sep, stock: 3 })).final).toEqual([3, 2]);
  });

  it('el backorder viejo que no es de la asignación queda como estaba', async () => {
    const otros = { nov: pedido('11', [bo(15)]) };
    expect((await probar({ sep: enParte(), stock: 3, otros })).final).toEqual([3, 17]);
  });

  it('lo suelto que se entrega no descuenta de nuevo lo que volvió, en cualquier orden', async () => {
    // 35 en backorder, 5 de ellas son las del renglón asignado; se piden 10 más.
    const lines = [deAsignado(5, [ref(5)]), suelta(10)];
    for (const orden of [lines, [...lines].reverse()]) {
      const sep = [...entera(), bo(30)];
      expect((await probar({ sep, stock: 5, lines: structuredClone(orden) })).final).toEqual([
        5, 40,
      ]);
    }
  });

  it.each([
    ['rechazada', { closedReason: 'cliente_rechazo_cpst' }],
    ['entregada en otro pedido', { closedReason: 'waitlist-confirm' }],
  ])('%s: no descuenta backorder', async (_n, extra) => {
    const sep = [
      linea('CANA1', 'cancelled', 5, { qtyOpen: 0, ...extra }),
      bo(2, { ...revertida, splitFromLineIndex: 0 }),
    ];
    expect((await probar({ sep, stock: 0 })).final).toEqual([0, 7]);
  });

  it('lo que volvió y ya no está abierto no baja otro backorder', async () => {
    const sep = [bo(5, { ...revertida, qtyOpen: 1 })];
    const otros = { nov: pedido('11', [bo(15)]) };
    // Las 5 del renglón más 15: la única abierta de las devueltas era la repetida.
    expect((await probar({ sep, stock: 0, otros })).final).toEqual([0, 20]);
  });

  it('si ahora se piden menos, el resto de lo devuelto sigue esperando', async () => {
    const lines = [deAsignado(4, [ref(5)])];
    expect((await probar({ sep: enParte(), stock: 3, lines })).final).toEqual([3, 2]);
  });

  it('el aviso cuenta solo lo entregado; el registro, todo lo descontado', async () => {
    const { b, r } = await probar({ sep: entera(), stock: 3 });
    expect(r.boAbsorbedTotal).toBe(3);
    expect(r).not.toHaveProperty('_boRepetidas');
    expect(b.registros('bo_absorbed')).toMatchObject([{ totalCubierto: 5, unidadesRepetidas: 2 }]);
    const nada = await probar({ sep: entera(), stock: 0 });
    expect(nada.r).toMatchObject({ boAbsorbedTotal: 0, absorptions: [] });
  });

  it.each([
    [0, [0, 15]],
    [3, [3, 12]],
    // Sobra stock: 3 que siguen asignadas + 0 elegidas; quedan las 12 elegidas.
    [8, [3, 12]],
  ])('con decisión y stock %i: queda lo elegido, sin repetir', async (stock, esperado) => {
    // 2 devueltas y 10 nuevas: se elige dejar las 12 y no entregar nada nuevo. Con las
    // 3 que siguen asignadas son las 15 pedidas.
    const { final } = await probar({
      sep: enParte(),
      stock,
      modo: 'exigir',
      lines: [deAsignado(15, [ref(5)])],
      boCarga: carga([dec(0, 12, 2)]),
    });
    expect(final).toEqual(esperado);
  });

  it.each([
    [0, [0, 20]],
    // Las 5 devueltas ya están en las 20: hay stock, pero se eligió entregar 0.
    [5, [0, 20]],
  ])(
    'con baja elegida y stock %i: las 20 elegidas ya incluyen las devueltas',
    async (stock, esperado) => {
      const { final } = await probar({
        sep: [...entera(), bo(30)],
        stock,
        modo: 'exigir',
        lines: [deAsignado(15, [ref(5)])],
        boCarga: carga([dec(0, 20, 35)]),
      });
      expect(final).toEqual(esperado);
    }
  );
});

describe('qué filas se muestran', () => {
  const inventado = [{ sku: 'INVENTADO', q: 0, xVisto: 1 }];
  const clienteDeOtro = (modo) => {
    const b = armar({
      modo,
      pedidos: {
        sep: pedido('09', [bo(30), bo(8, {}, 'REEL1')], { assignedVendorUid: 'vde-2' }),
      },
    });
    b.estado.roles['vde-2'] = { role: 'vendedor', vendor: 'VDE DOS' };
    b.estado.client_applications.alta.assignedVendor = 'VDE DOS';
    return b;
  };

  it.each(['apagado', 'pantalla', 'exigir'])(
    '%s: nunca van ids ni números de pedido',
    async (modo) => {
      const b = armar({ modo, pedidos: { sep: pedido('09', [bo(45)], { orderNumber: 4321 }) } });
      const r = await b.confirmar({ boCarga: carga([dec(0, 20, 1)]) });
      expect(r.errorCode).toBe('BO_DECISION_STALE');
      expect(r.data.repetidos[0].origenes).toEqual([
        { fecha: '2026-09-01T00:00:00.000Z', qty: 45 },
      ]);
      expect(JSON.stringify(r)).not.toMatch(/pedidoId|orderNumber|4321/);
    }
  );

  it('apagado, cliente de otro vendedor: rechaza sin ninguna fila', async () => {
    const b = clienteDeOtro('apagado');
    const antes = foto(b);
    // El vendedor que manda el navegador no cuenta.
    const mentira = { vendorAssigned: 'VDE UNO', assignedVendorUid: 'vde-1' };
    for (const boCarga of [
      carga([], inventado),
      carga([dec(0, 20, 1)]),
      carga([dec(0, 20, 1)], inventado),
    ]) {
      const r = await b.confirmar({ boCarga, ...mentira });
      expect(r).toMatchObject({ ok: false, errorCode: expect.stringMatching(/^BO_DECISION_/) });
      expect(r.data).toEqual({});
      expect(JSON.stringify(r)).not.toMatch(/CANA1|REEL1|sep/);
    }
    expect(foto(b)).toBe(antes);
  });

  it.each(['pantalla', 'exigir'])(
    '%s, cliente de otro vendedor: solo los repetidos',
    async (modo) => {
      const b = clienteDeOtro(modo);
      for (const otros of [[], inventado]) {
        const r = await b.confirmar({ boCarga: carga([], otros) });
        expect(r.data).toMatchObject({ repetidos: [{ sku: 'CANA1', x: 30 }], otros: [] });
        expect(r.data.puedeBajar).toEqual({ CANA1: false });
        expect(JSON.stringify(r)).not.toContain('REEL1');
      }
      // Acertar o errar una cantidad responde lo mismo.
      const tanteo = async (xVisto) =>
        (await b.confirmar({ boCarga: carga([dec(0, 40, 30)], [{ sku: 'REEL1', q: 8, xVisto }]) }))
          .errorCode;
      expect([await tanteo(8), await tanteo(7)]).toEqual([
        'BO_DECISION_INVALID',
        'BO_DECISION_INVALID',
      ]);
      // Y puede terminar: suma o desestima lo nuevo.
      const suma = clienteDeOtro(modo);
      expect((await suma.confirmar({ boCarga: carga([dec(0, 40, 30)]) })).ok).toBe(true);
      expect([suma.enBackorder(), suma.enBackorder('REEL1')]).toEqual([40, 8]);
      expect((await b.confirmar({ boCarga: carga([dec(0, 30, 30)]) })).ok).toBe(true);
      expect([b.enBackorder(), b.enBackorder('REEL1')]).toEqual([30, 8]);
    }
  );

  it('cliente sin vendedor en el master: decide de quién son los pedidos', async () => {
    const b = clienteDeOtro('pantalla');
    b.estado.client_applications = {};
    expect((await b.confirmar({ boCarga: carga() })).data.otros).toEqual([]);
    b.estado.pedidos.sep.assignedVendorUid = 'vde-1';
    expect((await b.confirmar({ boCarga: carga() })).data.otros).toMatchObject([{ sku: 'REEL1' }]);
  });

  it.each([
    ['admin', 'adm-1'],
    ['gerente', 'ger-1'],
  ])('%s: ve todo, como hasta ahora', async (callerRole, callerUid) => {
    for (const modo of ['apagado', 'pantalla']) {
      const b = clienteDeOtro(modo);
      const r = await b.confirmar({ boCarga: carga([], inventado) }, { callerRole, callerUid });
      expect(r.data.otros).toMatchObject([{ sku: 'REEL1', x: 8 }]);
    }
  });
});

describe('ids que no se aceptan', () => {
  it.each(['orden_w1', 'espera_req-00000001'])(
    'borrador %s: se rechaza siempre, es de las marcas del servidor',
    async (draftId) => {
      for (const extra of [{}, { boCarga: carga() }]) {
        const b = armar({ modo: 'apagado' });
        const antes = foto(b);
        const r = await b.confirmar({ draftId, ...extra });
        expect(r).toMatchObject({ errorCode: 'VALIDATION_ERROR', data: { field: 'draftId' } });
        expect(foto(b)).toBe(antes);
      }
    }
  );

  it.each(['.', '..', 'C/100', ' ', '__C100__'])(
    'cliente "%s": se rechaza solo si la app manda boCarga',
    async (cardCode) => {
      const b = armar({ modo: 'apagado' });
      const antes = foto(b);
      const r = await b.confirmar({ cardCode, boCarga: carga() });
      expect(r).toMatchObject({ errorCode: 'VALIDATION_ERROR', data: { field: 'cardCode' } });
      expect(r.message).toBe('El código del cliente no es válido.');
      expect(foto(b)).toBe(antes);
      expect((await b.confirmar({ cardCode })).ok).toBe(true);
    }
  );
});

describe('decidir con unidades que volvieron de asignado a backorder', () => {
  const revertida = { asigRevertidaReason: 'asig_sin_stock_revertida_a_bo' };
  const entera = () => [bo(5, revertida)];
  const enParte = () => [asig(3), bo(2, { ...revertida, splitFromLineIndex: 0 })];
  const junto = (n = 10) => [deAsignado(n, [ref(5)])];
  const partido = () => [deAsignado(5, [ref(5)]), cana(5)];

  /** Lo pedido es `x` + lo suelto + lo que sigue asignado: tiene que cerrar siempre. */
  async function cierra({ sep, x, e, q, stock, lines = junto(), vigentes = 0 }) {
    const salidas = [];
    for (const fallas of [0, 1, 2]) {
      const b = armar({
        modo: 'exigir',
        pedidos: { sep: pedido('09', sep()) },
        espera: { w1: enEspera([]) },
        stock: { CANA1: stock },
      });
      b.contencion.fallas = fallas;
      const r = await b.confirmar({
        origen: 'cpst',
        waitlistOrigenId: 'w1',
        autoAcceptStockChange: true,
        lines: structuredClone(lines),
        boCarga: carga([dec(e, q, x)]),
      });
      expect(r.ok).toBe(true);
      const sueltas = lines.reduce((s, l) => s + l.cantidad, 0) - 5;
      const desestimadas = x + sueltas - e - q;
      const final = [confirmadas(b), b.enBackorder()];
      expect(final[0] + final[1] + desestimadas).toBe(x + sueltas + vigentes);
      salidas.push(final);
    }
    expect(new Set(salidas.map(String)).size).toBe(1);
    return salidas[0];
  }

  describe.each([
    ['un renglón', junto()],
    ['dos renglones', partido()],
    ['dos renglones, el suelto primero', partido().reverse()],
  ])('%s', (_q, lines) => {
    it.each([
      ['entregar todo', 10, 0, 20, [10, 0]],
      ['dejar justo lo devuelto', 5, 5, 20, [5, 5]],
      ['dejar más', 3, 7, 20, [3, 7]],
      ['dejar menos', 2, 3, 20, [2, 3]],
      ['no entregar y dejar todo', 0, 10, 20, [0, 10]],
      ['no entregar y dejar menos', 0, 3, 20, [0, 3]],
    ])('volvieron las 5, %s', async (_n, e, q, stock, final) => {
      expect(await cierra({ sep: entera, x: 5, e, q, stock, lines })).toEqual(final);
    });

    it.each([
      ['entregar todo', 7, 0, [10, 0]],
      ['dejar justo lo devuelto', 5, 2, [8, 2]],
      ['dejar más', 3, 4, [6, 4]],
      ['dejar menos', 5, 1, [8, 1]],
    ])('volvieron 2 y siguen 3, %s', async (_n, e, q, final) => {
      expect(await cierra({ sep: enParte, x: 2, e, q, stock: 20, lines, vigentes: 3 })).toEqual(
        final
      );
    });
  });

  it('además de otro backorder viejo: cierra igual', async () => {
    const sep = () => [...entera(), bo(30)];
    expect(await cierra({ sep, x: 35, e: 8, q: 32, stock: 20 })).toEqual([8, 32]);
  });

  it('si el stock baja mientras confirma, lo que falta queda en backorder', async () => {
    // La foto dice 20; en vivo hay 4.
    for (const [sep, x, e, final] of [
      [entera, 5, 10, [4, 6]],
      [enParte, 2, 7, [4, 6]],
    ]) {
      const b = armar({
        modo: 'exigir',
        pedidos: { sep: pedido('09', sep()) },
        espera: { w1: enEspera([]) },
        stock: { CANA1: 20 },
      });
      const payload = {
        origen: 'cpst',
        waitlistOrigenId: 'w1',
        lines: junto(),
        boCarga: carga([dec(e, 0, x)]),
      };
      const fetchStockLive = async () => ({
        ok: true,
        skusLive: ['CANA1'],
        fisicoDep11: { CANA1: 4 },
      });
      expect((await b.confirmar(structuredClone(payload), { fetchStockLive })).errorCode).toBe(
        'STOCK_CHANGED'
      );
      const r = await b.confirmar({ ...payload, autoAcceptStockChange: true }, { fetchStockLive });
      expect(r.ok).toBe(true);
      expect([confirmadas(b), b.enBackorder()]).toEqual(final);
    }
  });

  it('si el renglón pide menos de lo asignado, lo que volvió cuenta una vez', async () => {
    // Pide 4 (3 siguen asignadas y 1 es devuelta) y 5 sueltas aparte.
    const lines = [deAsignado(4, [ref(5)]), cana(5)];
    const b = armar({
      modo: 'exigir',
      pedidos: { sep: pedido('09', enParte()) },
      espera: { w1: enEspera([]) },
      stock: { CANA1: 20 },
    });
    const r = await b.confirmar({
      origen: 'cpst',
      waitlistOrigenId: 'w1',
      lines,
      boCarga: carga([dec(7, 0, 2)]),
    });
    expect(r.ok).toBe(true);
    expect([confirmadas(b), b.enBackorder()]).toEqual([10, 0]);
  });

  it('una marca ya guardada sigue igual: lo devuelto sale por lo asignado', async () => {
    const item = { code: 'CANA1', qty: 10, asigRefs: [ref(5)], boCarga: marca(5, 5) };
    const b = armar({
      modo: 'exigir',
      pedidos: { sep: pedido('09', entera()) },
      espera: { w1: enEspera([item]) },
      stock: { CANA1: 20 },
    });
    const r = await b.confirmar({ origen: 'cpst', waitlistOrigenId: 'w1', lines: junto() });
    expect(r.ok).toBe(true);
    expect([confirmadas(b), b.enBackorder()]).toEqual([10, 0]);
  });
});

it('apagado, cliente de otro vendedor: acertar lo que tiene responde igual que errarlo', async () => {
  const b = armar({
    modo: 'apagado',
    pedidos: { sep: pedido('09', [bo(45)], { assignedVendorUid: 'vde-2' }) },
  });
  b.estado.client_applications = {};
  const antes = foto(b);
  for (const d of [dec(0, 20, 45), dec(0, 20, 44), dec(0, 55, 45), dec(0, 1, 1, 'OTRO')]) {
    const r = await b.confirmar({ boCarga: carga([d]) });
    expect(r).toMatchObject({ errorCode: 'BO_DECISION_INVALID', data: {} });
    expect(r.data).toEqual({});
  }
  expect(foto(b)).toBe(antes);
});
