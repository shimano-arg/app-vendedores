// Guardar una carga en lista de espera decidiendo el backorder, en una transacción.
import { beforeEach, describe, expect, it } from 'vitest';
import { PACHI_UIDS } from '../../functions/core/caller-role-gate.js';
import { guardarCargaEsperaCore } from '../../functions/core/guardar-carga-espera-core.js';
import { makeDb } from '../fixtures/firestore-falso.js';

const AHORA = new Date('2026-12-15T12:00:00.000Z');
const AT = AHORA.toISOString();
const VDE = { uid: 'vde-1', email: 'vde@example.com', role: 'vendedor' };
const REQ = 'req-00000001';
const MARCA_W1 = {
  tipo: 'orden_procesada',
  waitlistId: 'w1',
  pedidoId: null,
  requestId: REQ,
  createdAt: AT,
};

const bo = (code, qtyOpen, extra = {}) => ({ code, state: 'BO', qty: qtyOpen, qtyOpen, ...extra });
const ref = (pedidoId, qtyAsignada, sku = 'CANA1', lineIndex = 0) => ({
  pedidoId,
  lineIndex,
  sku,
  qtyAsignada,
});
const pedido = (mes, lines, extra = {}) => ({
  clientCardCode: 'C100',
  assignedVendorUid: 'vde-1',
  createdAt: `2026-${mes}-01T00:00:00.000Z`,
  lines,
  ...extra,
});

/** 45 de CANA1: 30 en septiembre y 15 en noviembre. 50 libres. */
function base({ modo = 'pantalla', espera = {}, pedidos, libre = { CANA1: 50 } } = {}) {
  return {
    app_config: {
      ...(modo && { backorder_carga: { modo } }),
      stock_snapshot: {
        warehouseBreakdown: JSON.stringify(
          Object.fromEntries(Object.entries(libre).map(([k, v]) => [k, { 11: v }]))
        ),
      },
    },
    pedidos: pedidos || {
      sep: pedido('09', [bo('CANA1', 30)]),
      nov: pedido('11', [bo('CANA1', 15)]),
    },
    revision_waitlist: espera,
  };
}

const enEspera = (items, extra = {}) => ({
  clientCardCode: 'C100',
  clientName: 'CLIENTE DE EJEMPLO',
  orderNumber: 700,
  ownerUid: 'vde-1',
  ownerEmail: 'vde@example.com',
  assignedVendorUid: 'vde-1',
  vendorAssigned: 'VENDEDOR UNO',
  createdAt: '2026-12-01T00:00:00.000Z',
  items,
  ...extra,
});
const marca = (e, n, q, qty) => ({ v: 1, e, n, q, qty, requestId: 'req-anterior' });

let estado;
let db;
const preparar = (opts) => {
  estado = base(opts);
  db = makeDb(estado);
};
const orden = (items, extra = {}) => ({
  clientName: 'CLIENTE DE EJEMPLO',
  clientCardCode: 'C100',
  orderNumber: 801,
  items,
  ...extra,
});
const item = (code, qty, extra = {}) => ({ code, desc: 'Producto', qty, ...extra });
const dec = (e, q, xVisto = 45, sku = 'CANA1') => ({ sku, e, q, xVisto });
const guardar = (payload, auth = VDE, deps = {}) =>
  guardarCargaEsperaCore(
    { fbDb: db.fbDb, now: () => AHORA, ...deps },
    {
      requestId: REQ,
      orden: orden([item('CANA1', 10)]),
      sourceLabel: 'creacion_manual',
      ...payload,
    },
    auth
  );
/** Órdenes en espera abiertas, con su id. */
const abiertas = () =>
  Object.entries(estado.revision_waitlist)
    .filter(([, w]) => !w.closedAt && w.stage !== 'consumed')
    .map(([id, w]) => ({ id, ...w }));
const lineas = (id) => estado.pedidos[id].lines.map((l) => [l.state, l.qtyOpen]);
const registros = (tipo = 'backorder_carga') =>
  Object.values(estado.operations_log || {}).filter((l) => l.type === tipo);

/** Comprueba el rechazo y que el estado quedó idéntico. */
async function rechaza(payload, errorCode, auth, deps) {
  const antes = structuredClone(estado);
  const r = await guardar(payload, auth, deps);
  expect(r).toMatchObject({ ok: false, errorCode });
  expect(db.ops).toEqual([]);
  expect(estado).toEqual(antes);
  return r;
}

beforeEach(() => preparar());

describe('crear sin decisiones', () => {
  it('sin repetidos crea la orden como hoy, sin marca, y apunta el cierre', async () => {
    const r = await guardar({
      orden: orden([item('REEL1', 3, { firstStockTotal: 5, firstBackorder: 0 })], {
        deliveryMethod: 'SUCURSAL',
        deliveryDetails: {
          sucursalDireccion: 'Calle 1'.padEnd(900, '.'),
          retiroDni: 1,
          raro: 'x',
        },
        observaciones: 'Frágil',
        source: 'crear-manual',
        assignedVendorUid: 'vde-1',
        vendorAssigned: 'VENDEDOR UNO',
      }),
    });
    const [w] = abiertas();
    expect(r).toEqual({
      ok: true,
      waitlistId: w.id,
      unified: false,
      absorbedOrderNumbers: [],
      sinOrden: false,
    });
    expect(estado.revision_waitlist[w.id]).toEqual({
      clientName: 'CLIENTE DE EJEMPLO',
      clientCardCode: 'C100',
      orderNumber: 801,
      deliveryMethod: 'SUCURSAL',
      deliveryDetails: { sucursalDireccion: 'Calle 1'.padEnd(500, '.') },
      observaciones: 'Frágil',
      source: 'crear-manual',
      assignedVendorUid: 'vde-1',
      vendorAssigned: 'VENDEDOR UNO',
      ownerUid: 'vde-1',
      ownerEmail: 'vde@example.com',
      cargadoPorUid: 'vde-1',
      cargadoPorEmail: 'vde@example.com',
      createdAt: AHORA,
      updatedAt: AHORA,
      items: [item('REEL1', 3, { firstStockTotal: 5, firstBackorder: 0 })],
    });
    expect(estado.revision_waitlist_locks.C100).toEqual({
      cardCode: 'C100',
      waitlistId: w.id,
      updatedAt: AT,
      updatedBy: 'vde-1',
      lastOperation: 'create',
      _version: 1,
    });
    expect(lineas('sep')).toEqual([['BO', 30]]);
    expect(registros()).toEqual([]);
  });

  it('dueño y fechas salen del servidor; lo que no está previsto se descarta', async () => {
    await guardar({
      orden: orden([item('REEL1', 3, { boCarga: marca(1, 1, 1, 3), otro: 1 })], {
        ownerUid: 'ajeno',
        ownerEmail: 'ajeno@example.com',
        cargadoPorUid: 'ajeno',
        createdAt: 'x',
        expiresAt: '2026-12-20',
        stage: 'consumed',
        closedAt: 'x',
        pedidosOrigenes: [ref('sep', 1)],
      }),
    });
    const [w] = abiertas();
    expect(w).toMatchObject({
      ownerUid: 'vde-1',
      ownerEmail: 'vde@example.com',
      cargadoPorUid: 'vde-1',
      createdAt: AHORA,
    });
    for (const k of ['expiresAt', 'stage', 'closedAt', 'pedidosOrigenes']) {
      expect(w).not.toHaveProperty(k);
    }
    expect(w.items).toEqual([item('REEL1', 3)]);
  });

  it('cliente sin código: crea sin preguntar ni leer pedidos', async () => {
    const r = await guardar({ orden: orden([item('CANA1', 10)], { clientCardCode: ' ' }) });
    expect(r).toMatchObject({ ok: true, unified: false, sinOrden: false });
    expect(abiertas()[0].items).toEqual([item('CANA1', 10)]);
    expect(estado.revision_waitlist_locks).toBeUndefined();
    expect(db.consultas.map((c) => c.col)).toEqual(['pedido_draft_locks']);
  });

  it('modo apagado o sin configurar: crea y unifica sin preguntar', async () => {
    for (const modo of ['apagado', null]) {
      preparar({ modo });
      expect(await guardar({})).toMatchObject({ ok: true, unified: false });
      expect(lineas('nov')).toEqual([['BO', 15]]);
      expect(db.consultas.some((c) => c.col === 'pedidos')).toBe(false);
    }
    preparar({ modo: 'apagado', espera: { w1: enEspera([item('CANA1', 4)]) } });
    await rechaza({}, 'UNIFICAR_REQUERIDO');
    expect(await guardar({ unificarCon: 'w1' })).toMatchObject({ ok: true, unified: true });
    expect(estado.revision_waitlist.w1.items).toEqual([
      item('CANA1', 14, { importedFromOrder: 0, mergedFrom: [{ orden: 0, qty: 10 }] }),
    ]);
  });

  it('apagado o sin poder leer el modo: respeta las decisiones que llegan', async () => {
    for (const modo of ['apagado', null]) {
      preparar({ modo });
      const r = await guardar({ decisiones: [dec(0, 20)] });
      expect(r).toMatchObject({ ok: true, sinOrden: true });
      expect([lineas('sep'), lineas('nov')]).toEqual([[['BO', 20]], [['cancelled', 0]]]);
    }
    preparar();
    const { collection } = db.fbDb;
    db.fbDb.collection = (col) => {
      const c = collection(col);
      if (col !== 'app_config') return c;
      const falla = async () => {
        throw new Error('sin conexión');
      };
      const doc = (id) => (id === 'backorder_carga' ? { get: falla } : c.doc(id));
      return { ...c, doc };
    };
    expect(await guardar({ decisiones: [dec(0, 20)] })).toMatchObject({ sinOrden: true });
    expect(lineas('sep')).toEqual([['BO', 20]]);
  });

  it('apagado: lo no decidido se carga como hoy; lo enviado se valida igual', async () => {
    const pedidos = () => ({ sep: pedido('09', [bo('CANA1', 30), bo('LINEA1', 8)]) });
    const carga = orden([item('CANA1', 10), item('LINEA1', 3)]);
    preparar({ modo: 'apagado', pedidos: pedidos() });
    await rechaza({ orden: carga, decisiones: [dec(0, 20, 99)] }, 'BO_DECISION_STALE');
    await rechaza({ orden: carga, decisiones: [dec(0, 99, 30)] }, 'BO_DECISION_INVALID');
    expect(await guardar({ orden: carga, decisiones: [dec(0, 20, 30)] })).toMatchObject({
      ok: true,
    });
    expect(abiertas()[0].items).toEqual([item('LINEA1', 3)]);
    expect(lineas('sep')).toEqual([
      ['BO', 20],
      ['BO', 8],
    ]);
    preparar({ modo: 'apagado', pedidos: pedidos() });
    await guardar({ orden: carga, decisiones: [dec(0, 40, 30, 'cana1')] });
    expect(abiertas()[0].items.map((i) => [i.code, i.qty, !!i.boCarga])).toEqual([
      ['CANA1', 10, true],
      ['LINEA1', 3, false],
    ]);
  });

  it('renglones repetidos dentro de la carga quedan en uno', async () => {
    await guardar({ orden: orden([item('REEL1', 3), item(' reel1 ', 2)]) });
    expect(abiertas()[0].items).toEqual([item('REEL1', 5)]);
  });
});

describe('decisiones', () => {
  it('repetido sin decidir: avisa con las filas y no escribe nada', async () => {
    for (const modo of ['pantalla', 'exigir']) {
      preparar({ modo });
      const r = await rechaza(
        { orden: orden([item(' cana1 ', 10), item('REEL1', 1)]) },
        'BO_DECISION_REQUIRED'
      );
      expect(r.data).toMatchObject({
        clientName: 'CLIENTE DE EJEMPLO',
        otros: [],
        puedeBajar: { CANA1: true },
        skus: ['CANA1'],
      });
      expect(r.data.repetidos).toHaveLength(1);
      const fila = { sku: 'CANA1', p: 45, w: 0, x: 45, y: 10, libre: 50 };
      expect(r.data.repetidos[0]).toMatchObject(fila);
    }
  });

  it('45+10 dejando 20: baja del más nuevo, no crea orden y deja un registro', async () => {
    const r = await guardar({ decisiones: [dec(0, 20)] });
    expect(r).toEqual({
      ok: true,
      waitlistId: null,
      unified: false,
      absorbedOrderNumbers: [],
      sinOrden: true,
    });
    expect(estado.pedidos.nov.lines[0]).toMatchObject({
      state: 'cancelled',
      qtyOpen: 0,
      qtyCancelled: 15,
      cancelReason: 'ajuste-backorder-carga',
    });
    expect(lineas('sep')).toEqual([['BO', 20]]);
    expect(estado.pedidos.sep).toMatchObject({ lastRepartoAt: AT, lastRepartoBy: VDE.email });
    expect(estado.pedidos.sep.repartoHistory).toEqual([
      {
        sku: 'CANA1',
        delta: -10,
        baselineBefore: 30,
        newQty: 20,
        type: 'bo-carga',
        at: AT,
        by: VDE.email,
        requestId: REQ,
      },
    ]);
    expect(estado.revision_waitlist).toEqual({});
    expect(estado.revision_waitlist_locks).toBeUndefined();
    const quitado = [
      { pedidoId: 'nov', unidades: 15 },
      { pedidoId: 'sep', unidades: 10 },
    ];
    expect(registros()).toEqual([
      {
        type: 'backorder_carga',
        userUid: 'vde-1',
        cardCode: 'C100',
        via: 'lista_espera',
        requestId: REQ,
        timestamp: AHORA,
        waitlistId: null,
        orderNumber: null,
        cambios: [{ sku: 'CANA1', x: 45, y: 10, e: 0, q: 20, quitado }],
        // Lo que lee el panel de auditoría.
        action: 'backorder_carga',
        entityType: 'revision_waitlist',
        entityName: '',
        userEmail: VDE.email,
        userRole: 'vendedor',
        details: {
          cliente: 'C100',
          productos: ['CANA1: tenía 45, pidió 10, entregar ahora 0, queda 20'],
        },
      },
    ]);
  });

  it('entregar 10 y dejar 35: pedidos intactos y renglón marcado', async () => {
    const r = await guardar({ decisiones: [dec(10, 35)] });
    expect(r).toMatchObject({ ok: true, sinOrden: false, unified: false });
    expect([lineas('sep'), lineas('nov')]).toEqual([[['BO', 30]], [['BO', 15]]]);
    expect(abiertas()[0].items).toEqual([
      item('CANA1', 10, { boCarga: { v: 1, e: 10, n: 0, q: 35, qty: 10, requestId: REQ } }),
    ]);
    expect(registros()).toHaveLength(1);
    expect(registros()[0]).toMatchObject({
      waitlistId: r.waitlistId,
      orderNumber: 801,
      entityName: 'ORDEN 801',
    });
  });

  it('un repetido desestimado sale de la orden y el resto queda', async () => {
    await guardar({
      orden: orden([item('CANA1', 10), item('REEL1', 2)]),
      decisiones: [dec(0, 45)],
    });
    expect(abiertas()[0].items).toEqual([item('REEL1', 2)]);
  });

  it('la carga no puede declarar unidades asignadas para saltear la pregunta', async () => {
    const asigRefs = [ref('ped-a', 10)];
    const carga = orden([item('CANA1', 10, { origen: 'stock-asignado', asigRefs })]);
    const r = await rechaza({ orden: carga }, 'BO_DECISION_REQUIRED');
    expect(r.data.repetidos[0].y).toBe(10);
    await guardar({ orden: carga, decisiones: [dec(0, 55)] });
    expect(abiertas()[0].items[0]).not.toHaveProperty('asigRefs');
    expect(abiertas()[0].items[0]).not.toHaveProperty('origen');
  });

  it('otros: baja un SKU que no está en la carga', async () => {
    preparar({ pedidos: { sep: pedido('09', [bo('CANA1', 30), bo('LINEA1', 8)]) } });
    await guardar({
      orden: orden([item('REEL1', 2)]),
      otros: [{ sku: 'linea1', q: 3, xVisto: 8 }],
    });
    expect(lineas('sep')).toEqual([
      ['BO', 30],
      ['BO', 3],
    ]);
    expect(abiertas()[0].items).toEqual([item('REEL1', 2)]);
    expect(registros()[0].cambios).toEqual([
      { sku: 'LINEA1', x: 8, y: 0, e: 0, q: 3, quitado: [{ pedidoId: 'sep', unidades: 5 }] },
    ]);
  });

  it('cambió el backorder o no alcanza el stock: STALE con las filas nuevas', async () => {
    const r = await rechaza({ decisiones: [dec(0, 20, 40)] }, 'BO_DECISION_STALE');
    expect(r.data).toMatchObject({ skus: ['CANA1'], repetidos: [{ x: 45 }] });
    preparar({ libre: { CANA1: 3 } });
    await rechaza({ decisiones: [dec(10, 35)] }, 'BO_DECISION_STALE');
  });

  it('sin permiso para bajar: INVALID; sumar sí puede', async () => {
    const ajeno = { ...VDE, uid: 'vde-2' };
    const restringido = { ...VDE, uid: PACHI_UIDS[0] };
    for (const auth of [ajeno, restringido]) {
      preparar();
      const r = await rechaza({ decisiones: [dec(0, 20)] }, 'BO_DECISION_INVALID', auth);
      expect(r.data).toMatchObject({ puedeBajar: { CANA1: false }, skus: ['CANA1'] });
      expect(await guardar({ decisiones: [dec(0, 55)] }, auth)).toMatchObject({ ok: true });
      expect(abiertas()[0].items[0]).toMatchObject({ qty: 10, boCarga: { e: 0, n: 10, q: 55 } });
    }
  });

  it('vendedor: bajar lo que espera exige que la orden sea de su cliente', async () => {
    const con = (assignedVendorUid) =>
      preparar({
        pedidos: {},
        espera: { w1: enEspera([item('CANA1', 8)], { assignedVendorUid }) },
      });
    const bajarRepetido = { unificarCon: 'w1', decisiones: [dec(0, 5, 8)] };
    const bajarOtro = {
      unificarCon: 'w1',
      orden: orden([item('REEL1', 1)]),
      otros: [{ sku: 'CANA1', q: 5, xVisto: 8 }],
    };
    for (const uid of ['vde-9', '']) {
      con(uid);
      const r = await rechaza(bajarRepetido, 'BO_DECISION_INVALID');
      expect(r.data.puedeBajar).toEqual({ CANA1: false });
      await rechaza(bajarOtro, 'BO_DECISION_INVALID');
      const suma = { unificarCon: 'w1', decisiones: [dec(0, 18, 8)] };
      expect(await guardar(suma)).toMatchObject({ ok: true, unified: true });
      con(uid);
      const desestima = { unificarCon: 'w1', decisiones: [dec(0, 8, 8)] };
      expect(await guardar(desestima)).toMatchObject({ ok: true });
      expect(estado.revision_waitlist.w1.items[0].qty).toBe(8);
    }
    for (const p of [bajarRepetido, bajarOtro]) {
      con('vde-1');
      expect(await guardar(p)).toMatchObject({ ok: true });
      expect(estado.revision_waitlist.w1.items[0].qty).toBe(5);
      con('vde-9');
      expect(await guardar(p, { ...VDE, uid: 'ger', role: 'gerente' })).toMatchObject({ ok: true });
    }
  });

  it('excluirPedidoId: ese pedido no cuenta ni baja', async () => {
    const r = await rechaza({ excluirPedidoId: 'nov' }, 'BO_DECISION_REQUIRED');
    expect(r.data.repetidos[0].x).toBe(30);
    await guardar({ excluirPedidoId: 'nov', decisiones: [dec(0, 20, 30)] });
    expect([lineas('sep'), lineas('nov')]).toEqual([[['BO', 20]], [['BO', 15]]]);
  });

  it('150 repetidos en 40 pedidos: una transacción y una escritura por pedido', async () => {
    const skus = Array.from({ length: 150 }, (_, i) => `SKU${i}`);
    const pedidos = {};
    for (let i = 0; i < 40; i++) {
      pedidos[`p${i}`] = pedido(
        String((i % 12) + 1).padStart(2, '0'),
        skus.map((s) => bo(s, 1))
      );
    }
    preparar({ pedidos });
    const r = await guardar({
      orden: orden(skus.map((s) => item(s, 2))),
      decisiones: skus.map((s) => dec(0, 0, 40, s)),
    });
    expect(r).toMatchObject({ ok: true, sinOrden: true });
    expect(db.transacciones()).toBe(1);
    expect(db.ops.filter((o) => o.col === 'pedidos')).toHaveLength(40);
    expect(new Set(db.ops.map((o) => `${o.col}/${o.id}`)).size).toBe(db.ops.length);
    for (const p of Object.values(estado.pedidos)) {
      expect(p.lines.every((l) => l.state === 'cancelled')).toBe(true);
      expect(p.repartoHistory).toHaveLength(150);
    }
  });
});

describe('unificar con la orden abierta', () => {
  const asigRefs = [ref('ped-a', 5)];
  const conEspera = () =>
    preparar({
      espera: {
        w1: enEspera(
          [
            item('CANA1', 8, { origen: 'stock-asignado', asigRefs, precio: 100 }),
            item('REEL1', 3, { boCarga: marca(1, 2, 4, 3) }),
          ],
          {
            pedidosOrigenes: asigRefs,
            assignedVendorUid: 'vde-9',
            vendorAssigned: 'VENDEDOR NUEVE',
          }
        ),
        w0: enEspera([item('CANA1', 2), item('NYLON1', 6)], {
          orderNumber: 650,
          createdAt: '2026-11-20T00:00:00.000Z',
        }),
        vieja: enEspera([item('CANA1', 99)], { closedAt: '2026-01-01', stage: 'consumed' }),
        ajena: enEspera([item('CANA1', 99)], { clientCardCode: 'C200' }),
      },
    });

  it('primero pide unificar, antes que decidir', async () => {
    conEspera();
    const r = await rechaza({}, 'UNIFICAR_REQUERIDO');
    expect(r.data).toEqual({ waitlistId: 'w1', orderNumber: 700, otras: 1 });
    await rechaza({ unificarCon: 'w0' }, 'UNIFICAR_REQUERIDO');
    const r2 = await rechaza({ unificarCon: 'w1' }, 'BO_DECISION_REQUIRED');
    // espera: 3 sueltas de w1 + 2 de w0
    expect(r2.data.repetidos[0]).toMatchObject({ p: 45, w: 5, x: 50, y: 10 });
  });

  it('un renglón por SKU, conserva la orden y consume las sobrantes', async () => {
    conEspera();
    const r = await guardar({ unificarCon: 'w1', decisiones: [dec(4, 48, 50)] });
    expect(r).toEqual({
      ok: true,
      waitlistId: 'w1',
      unified: true,
      targetOrderNumber: 700,
      absorbedOrderNumbers: [650],
      sinOrden: false,
    });
    const w = estado.revision_waitlist.w1;
    expect(w).toMatchObject({
      orderNumber: 700,
      ownerUid: 'vde-1',
      assignedVendorUid: 'vde-9',
      vendorAssigned: 'VENDEDOR NUEVE',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: AHORA,
      pedidosOrigenes: asigRefs,
      source: 'stock-asignado-batch',
      unifiedFrom: [
        { orderNumber: 801, source: 'creacion_manual', timestamp: AT, by: VDE.email },
        { orderNumber: 650, source: 'unificacion_absorbida', timestamp: AT, by: VDE.email },
      ],
    });
    expect(w.items.map((i) => [i.code, i.qty])).toEqual([
      ['CANA1', 12], // 5 asignadas + max(4, 7)
      ['REEL1', 3],
      ['NYLON1', 6],
    ]);
    expect(w.items[0]).toMatchObject({
      precio: 100,
      origen: 'stock-asignado',
      asigRefs,
      importedFromOrder: 0,
      mergedFrom: [
        { orden: 0, qty: 10 },
        { orden: 650, qty: 2 },
      ],
      boCarga: { v: 1, e: 4, n: 7, q: 48, qty: 7, requestId: REQ },
    });
    expect(w.items[1]).toEqual(item('REEL1', 3, { boCarga: marca(1, 2, 4, 3) }));
    expect(estado.revision_waitlist.w0).toMatchObject({
      stage: 'consumed',
      closedAt: AT,
      closedReason: 'unified_into_v42',
      unifiedInto: 'w1',
      unifiedIntoOrderNumber: 700,
    });
    expect(estado.revision_waitlist_locks.C100).toMatchObject({ waitlistId: 'w1', updatedAt: AT });
    expect(abiertas().map((x) => x.id)).toEqual(['w1', 'ajena']);
  });

  it('si la orden a unificar ya no está abierta, crea una nueva', async () => {
    preparar({ espera: { w1: enEspera([item('REEL1', 1)], { closedAt: 'x' }) } });
    estado.revision_waitlist_locks = { C100: { waitlistId: 'w1', updatedAt: 'antes' } };
    const r = await guardar({ unificarCon: 'w1', decisiones: [dec(10, 35)] });
    expect(r).toMatchObject({ ok: true, unified: false });
    expect(r.waitlistId).not.toBe('w1');
    expect(estado.revision_waitlist_locks.C100.waitlistId).toBe(r.waitlistId);
  });

  it('la orden abierta queda vacía: se borra, deja la marca y el cierre deja de apuntarla', async () => {
    preparar({ espera: { w1: enEspera([item('CANA1', 4)]) } });
    estado.revision_waitlist_locks = { C100: { waitlistId: 'w1', updatedAt: 'antes' } };
    const r = await guardar({ unificarCon: 'w1', decisiones: [dec(0, 45, 49)] });
    // T=45 alcanza con los pedidos: lo que esperaba y lo nuevo se van
    expect(r).toMatchObject({ ok: true, waitlistId: null, unified: false, sinOrden: true });
    expect(estado.revision_waitlist).toEqual({});
    expect(estado.pedido_draft_locks.orden_w1).toEqual(MARCA_W1);
    expect(estado.revision_waitlist_locks.C100).toMatchObject({ waitlistId: null, updatedAt: AT });
    expect(registros()[0]).toMatchObject({
      waitlistId: 'w1',
      orderNumber: 700,
      cambios: [{ sku: 'CANA1' }],
    });
    expect(registros('waitlist_unificar_v42')[0]).toMatchObject({
      waitlistId: 'w1',
      targetOrderNumber: 700,
      cerrada: true,
    });
    expect([lineas('sep'), lineas('nov')]).toEqual([[['BO', 30]], [['BO', 15]]]);
  });

  it.each([
    ['cantidad 0', [item('CANA1', 4), item('CANA1', 0)]],
    ['cantidad que no es un número', [item('CANA1', 4), item('CANA1', 'cuatro')]],
    [
      'otro producto guardado sin code',
      [
        { sku: 'CANA1', qty: 4 },
        { sku: 'REEL1', qty: 2 },
      ],
    ],
    ['items que no es una lista', { 0: item('REEL1', 2) }],
  ])('queda vacía pero tenía %s: se cierra con sus datos, no se borra', async (_q, items) => {
    preparar({ espera: { w1: enEspera(items) } });
    const w = Array.isArray(items) ? 4 : 0;
    const r = await guardar({ unificarCon: 'w1', decisiones: [dec(0, 45, 45 + w)] });
    expect(r).toMatchObject({ ok: true, sinOrden: true });
    expect(estado.revision_waitlist.w1).toMatchObject({
      stage: 'consumed',
      closedAt: AT,
      closedReason: 'ajuste-backorder-carga',
      items,
    });
    expect(estado.pedido_draft_locks.orden_w1).toEqual(MARCA_W1);
  });

  it('se desestima lo nuevo pero la orden conserva renglones: sigue abierta', async () => {
    preparar({ espera: { w1: enEspera([item('REEL1', 1)]) } });
    const r = await guardar({ unificarCon: 'w1', decisiones: [dec(0, 45)] });
    expect(estado.pedido_draft_locks).not.toHaveProperty('orden_w1');
    expect(r).toMatchObject({ waitlistId: 'w1', unified: true, sinOrden: false });
    expect(estado.revision_waitlist.w1.items).toEqual([item('REEL1', 1)]);
  });

  it('el renglón asignado que se había achicado a mano no vuelve a crecer', async () => {
    const achicado = item('CANA1', 3, { origen: 'stock-asignado', asigRefs: [ref('a', 5)] });
    preparar({ espera: { w1: enEspera([achicado]) } });
    await guardar({ unificarCon: 'w1', decisiones: [dec(0, 49)] });
    expect(estado.revision_waitlist.w1.items[0]).toMatchObject({
      qty: 7,
      asigRefs: [ref('a', 3)],
      boCarga: { n: 4, qty: 4 },
    });
  });

  it('asignadas que solo figuran en pedidosOrigenes no cuentan como sueltas', async () => {
    preparar({
      espera: { w1: enEspera([item('CANA1', 5)], { pedidosOrigenes: [ref('a', 5)] }) },
    });
    const r = await rechaza({ unificarCon: 'w1' }, 'BO_DECISION_REQUIRED');
    expect(r.data.repetidos[0]).toMatchObject({ w: 0, x: 45 });
    await guardar({ unificarCon: 'w1', decisiones: [dec(0, 45)] });
    expect(estado.revision_waitlist.w1.items[0]).toMatchObject({ qty: 5, asigRefs: [ref('a', 5)] });
  });

  it('sin decidir, lo asignado que figura en pedidosOrigenes no se escribe en el renglón', async () => {
    for (const modo of ['apagado', 'pantalla']) {
      preparar({
        modo,
        espera: {
          w1: enEspera([item('REEL1', 5)], { pedidosOrigenes: [ref('a', 5, 'REEL1')] }),
          w0: enEspera([item('REEL1', 2)], { createdAt: '2026-11-20T00:00:00.000Z' }),
        },
      });
      await guardar({ unificarCon: 'w1', orden: orden([item('NYLON1', 1)]) });
      const [fila] = estado.revision_waitlist.w1.items;
      expect(fila).toMatchObject({ code: 'REEL1', qty: 7 });
      expect(fila).not.toHaveProperty('asigRefs');
      expect(fila).not.toHaveProperty('origen');
    }
  });

  it('absorber dos entregas ya decididas las combina sin inflar lo que espera', async () => {
    const dos = (m0, otros) => {
      preparar({
        espera: {
          w1: enEspera([
            item('CANA1', 15, {
              origen: 'stock-asignado',
              asigRefs: [ref('a', 5)],
              boCarga: marca(10, 0, 35, 10),
            }),
          ]),
          w0: enEspera([item('CANA1', 5, m0 && { boCarga: m0 })], {
            createdAt: '2026-11-20T00:00:00.000Z',
          }),
        },
      });
      return guardar({ unificarCon: 'w1', orden: orden([item('REEL1', 1)]), otros });
    };
    const fila = () => estado.revision_waitlist.w1.items[0];
    for (const otros of [undefined, [{ sku: 'CANA1', q: 45, xVisto: 45 }]]) {
      await dos(marca(5, 0, 40, 5), otros);
      expect(fila()).toMatchObject({
        qty: 20,
        boCarga: { v: 1, e: 15, n: 0, q: 75, qty: 15, requestId: REQ },
      });
    }
    await dos(marca(0, 5, 45, 5));
    expect(fila()).toMatchObject({ qty: 15, boCarga: { e: 10, n: 5, qty: 10 } });
    await dos(null);
    expect(fila().qty).toBe(20);
    expect(fila()).not.toHaveProperty('boCarga');
  });

  it('unificar deja registro aunque no haya decisiones', async () => {
    preparar({
      modo: 'apagado',
      espera: {
        w1: enEspera([item('REEL1', 1)]),
        w0: enEspera([item('NYLON1', 1)], { orderNumber: 650, createdAt: '2026-01-01' }),
      },
    });
    await guardar({ unificarCon: 'w1' });
    expect(registros()).toEqual([]);
    expect(registros('waitlist_unificar_v42')).toEqual([
      {
        type: 'waitlist_unificar_v42',
        userUid: 'vde-1',
        timestamp: AHORA,
        requestId: REQ,
        cardCode: 'C100',
        source: 'creacion_manual',
        waitlistId: 'w1',
        targetOrderNumber: 700,
        incomingItems: 1,
        absorbedCount: 1,
        absorbedOrderNumbers: [650],
        cerrada: false,
      },
    ]);
  });

  it('marca vencida que volvería a coincidir al sumar: se descarta', async () => {
    preparar({
      modo: 'apagado',
      espera: { w1: enEspera([item('CANA1', 4, { qtyOpen: 4, boCarga: marca(10, 0, 35, 10) })]) },
    });
    await guardar({ unificarCon: 'w1', orden: orden([item('CANA1', 6)]) });
    const [fila] = estado.revision_waitlist.w1.items;
    expect(fila).toMatchObject({ qty: 10, qtyOpen: 10 });
    expect(fila).not.toHaveProperty('boCarga');
  });

  it('orden vieja sin vendedor: toma el del cliente que trae la carga', async () => {
    preparar({
      espera: { w1: enEspera([item('REEL1', 1)], { assignedVendorUid: '', vendorAssigned: '' }) },
    });
    await guardar({
      unificarCon: 'w1',
      orden: orden([item('NYLON1', 1)], {
        vendorAssigned: 'VENDEDOR UNO',
        ownerVendor: 'VENDEDOR UNO',
        assignedVendorUid: 'vde-1',
        assignedVendorEmail: 'vde@example.com',
      }),
    });
    expect(estado.revision_waitlist.w1).toMatchObject({
      vendorAssigned: 'VENDEDOR UNO',
      ownerVendor: 'VENDEDOR UNO',
      assignedVendorUid: 'vde-1',
      ownerUid: 'vde-1',
    });
  });
});

describe('otros que esperan en la orden abierta', () => {
  const conMarca = (m, qty, extra = {}) =>
    preparar({
      espera: { w1: enEspera([item('CANA1', qty, { ...(m && { boCarga: m }), ...extra })]) },
    });
  const bajar = (q, xVisto) =>
    guardar({
      unificarCon: 'w1',
      orden: orden([item('REEL1', 1)]),
      otros: [{ sku: 'CANA1', q, xVisto }],
    });
  const fila = () => estado.revision_waitlist.w1.items.find((i) => i.code === 'CANA1');

  it('conserva la entrega ya decidida', async () => {
    conMarca(marca(10, 0, 35, 10), 10);
    await bajar(20, 45);
    expect([lineas('sep'), lineas('nov')]).toEqual([[['BO', 20]], [['cancelled', 0]]]);
    expect(fila()).toMatchObject({
      qty: 10,
      boCarga: { v: 1, e: 10, n: 0, q: 10, qty: 10, requestId: REQ },
    });
    expect(registros()[0].cambios[0]).toMatchObject({ x: 45, y: 0, e: 10, q: 10 });
  });
  it('la entrega no puede superar lo que queda', async () => {
    conMarca(marca(10, 0, 35, 10), 10);
    await bajar(6, 45);
    expect(fila()).toMatchObject({ qty: 6, boCarga: { e: 6, n: 0, q: 0, qty: 6 } });
  });
  it('saca primero de la espera y deja las asignadas', async () => {
    conMarca(null, 12, { origen: 'stock-asignado', asigRefs: [ref('a', 5)] });
    await bajar(47, 52);
    expect(fila()).toMatchObject({ qty: 7, asigRefs: [ref('a', 5)] });
    expect(fila()).not.toHaveProperty('boCarga');
    expect(lineas('nov')).toEqual([['BO', 15]]);
  });
  it('sin marca vigente baja la cantidad y no marca: la entrega nadie la eligió', async () => {
    for (const m of [null, marca(3, 0, 5, 3)]) {
      conMarca(m, 10);
      estado.pedidos = {};
      await bajar(8, 10);
      expect(fila()).toEqual(item('CANA1', 8));
      expect(registros()[0].cambios[0]).toMatchObject({ x: 10, e: 0, q: 8 });
    }
  });
  it('una de las órdenes sin marca: queda la demanda que espera, sin marca', async () => {
    preparar({
      espera: {
        w1: enEspera([item('CANA1', 10, { boCarga: marca(10, 4, 35, 10) })]),
        w0: enEspera([item('CANA1', 6)], { createdAt: '2026-11-20T00:00:00.000Z' }),
      },
    });
    await bajar(50, 55); // 45 en pedidos + 4 + 6
    expect(fila().qty).toBe(5);
    expect(fila()).not.toHaveProperty('boCarga');
  });
  it('todas con marca vigente: conserva la suma de las entregas', async () => {
    preparar({
      espera: {
        w1: enEspera([item('CANA1', 10, { boCarga: marca(10, 0, 35, 10) })]),
        w0: enEspera([item('CANA1', 5, { boCarga: marca(5, 0, 40, 5) })], {
          createdAt: '2026-11-20T00:00:00.000Z',
        }),
      },
    });
    await bajar(40, 45);
    expect(fila()).toMatchObject({ qty: 15, boCarga: { e: 15, n: 0, q: 25, qty: 15 } });
  });
  it('si solo espera con asignadas, baja los pedidos y el renglón queda intacto', async () => {
    const asignado = { origen: 'stock-asignado', asigRefs: [ref('a', 5)] };
    conMarca(null, 5, asignado);
    await bajar(30, 45);
    expect(fila()).toEqual(item('CANA1', 5, asignado));
    expect([lineas('sep'), lineas('nov')]).toEqual([[['BO', 30]], [['cancelled', 0]]]);
  });
  it('en cero el renglón sale de la orden', async () => {
    conMarca(null, 4);
    await bajar(0, 49);
    expect(fila()).toBeUndefined();
    expect([lineas('sep'), lineas('nov')]).toEqual([[['cancelled', 0]], [['cancelled', 0]]]);
  });
  it('sin decidir queda intacto, con su marca', async () => {
    conMarca(marca(10, 0, 35, 10), 10);
    await guardar({ unificarCon: 'w1', orden: orden([item('REEL1', 1)]) });
    expect(fila()).toEqual(item('CANA1', 10, { boCarga: marca(10, 0, 35, 10) }));
  });
});

describe('reintentos', () => {
  it('el mismo requestId devuelve lo mismo y ajusta una sola vez', async () => {
    const payload = { decisiones: [dec(5, 20)] };
    const r1 = await guardar(payload);
    const despues = structuredClone(estado);
    expect(await guardar(payload)).toEqual({ ...r1, repetida: true });
    expect(estado).toEqual(despues);
    expect(estado.pedido_draft_locks[`espera_${REQ}`]).toMatchObject({
      uid: 'vde-1',
      respuesta: r1,
    });
  });
  it('otro usuario no puede reusarlo', async () => {
    await guardar({ decisiones: [dec(5, 20)] });
    const despues = structuredClone(estado);
    const r = await guardar({ decisiones: [dec(5, 20)] }, { ...VDE, uid: 'vde-2' });
    expect(r).toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
    expect(estado).toEqual(despues);
  });
  it('la respuesta repetida se marca, pero la marca no se guarda', async () => {
    const payload = { orden: orden([item('REEL1', 3)]) };
    expect(await guardar(payload)).not.toHaveProperty('repetida');
    expect(await guardar(payload)).toMatchObject({ ok: true, repetida: true });
    expect(estado.pedido_draft_locks[`espera_${REQ}`].respuesta).not.toHaveProperty('repetida');
  });

  it('un rechazo no queda guardado: se reenvía con el mismo requestId', async () => {
    await rechaza({}, 'BO_DECISION_REQUIRED');
    expect(await guardar({ decisiones: [dec(0, 45)] })).toMatchObject({ ok: true });
  });
});

describe('alcance del interno', () => {
  const INT = { uid: 'int-1', email: 'int@example.com', role: 'interno' };
  const roles = { 'vde-9': { role: 'vendedor', internalPartnerUid: 'int-1' } };
  const getRoleDoc = async (uid) => roles[uid] || null;
  const espera = (extra) => ({
    w1: enEspera([item('REEL1', 1)], { assignedVendorUid: 'vde-9', ...extra }),
  });
  const payload = { unificarCon: 'w1', orden: orden([item('NYLON1', 1)]) };

  it('no modifica órdenes de otra pareja, tampoco las absorbidas', async () => {
    preparar({ espera: espera({ assignedVendorUid: 'vde-3' }) });
    await rechaza(payload, 'INTERNO_FUERA_DE_PAREJA', INT, { getRoleDoc });
    preparar({
      espera: {
        ...espera(),
        w0: enEspera([item('REEL1', 1)], { assignedVendorUid: 'vde-3', createdAt: '2026-01-01' }),
      },
    });
    const r = await rechaza(payload, 'INTERNO_FUERA_DE_PAREJA', INT, { getRoleDoc });
    expect(r.data).toEqual({ waitlistFueraDeAlcance: 'w0' });
  });
  it('sí las de su pareja, leyendo el rol de la base si no se inyecta', async () => {
    preparar({ espera: espera() });
    estado.roles = roles;
    expect(await guardar(payload, INT)).toMatchObject({ ok: true, unified: true });
  });
});

describe('alcance del vendedor: la que cargó él o la de su cliente', () => {
  const payload = { unificarCon: 'w1', orden: orden([item('NYLON1', 1)]) };
  const con = (w1, w0) =>
    preparar({
      espera: {
        w1: enEspera([item('REEL1', 1)], w1),
        ...(w0 && { w0: enEspera([item('REEL1', 1)], { createdAt: '2026-01-01', ...w0 }) }),
      },
    });

  it('modifica la que cargó otro para un cliente suyo', async () => {
    con({ ownerUid: 'vde-9', assignedVendorUid: 'vde-1' });
    expect(await guardar(payload)).toMatchObject({ ok: true, unified: true });
  });

  it('no modifica la que cargó otro para un cliente ajeno', async () => {
    con({ ownerUid: 'vde-9', assignedVendorUid: 'vde-9' });
    const r = await rechaza(payload, 'PERMISSION_DENIED');
    expect(r.message).toMatch(/la cargó otra persona/);
    expect(r.data).toEqual({ waitlistFueraDeAlcance: 'w1' });
  });

  it('tampoco absorbe una ajena', async () => {
    con({ ownerUid: 'vde-1' }, { ownerUid: 'vde-9', assignedVendorUid: 'vde-9' });
    const r = await rechaza(payload, 'PERMISSION_DENIED');
    expect(r.data).toEqual({ waitlistFueraDeAlcance: 'w0' });
  });

  it('sí la que cargó él, sea dueño o quien la cargó', async () => {
    con({ ownerUid: 'vde-1', assignedVendorUid: 'vde-9' });
    expect(await guardar(payload)).toMatchObject({ ok: true, unified: true });
    con({ ownerUid: 'vde-9', cargadoPorUid: 'vde-1' });
    expect(await guardar(payload)).toMatchObject({ ok: true, unified: true });
  });

  it('admin y gerente: la de cualquiera', async () => {
    for (const role of ['admin', 'gerente']) {
      con({ ownerUid: 'vde-9' });
      expect(await guardar(payload, { ...VDE, uid: 'x', role })).toMatchObject({ unified: true });
    }
  });
});

describe('validación de la entrada', () => {
  it('rechaza sin leer ni escribir', async () => {
    const malos = [
      { requestId: 'corto' },
      { requestId: 'con/barra-123' },
      { requestId: undefined },
      { orden: undefined },
      { orden: orden([]) },
      { orden: orden('x') },
      { orden: orden(Array.from({ length: 501 }, (_, i) => item(`S${i}`, 1))) },
      { orden: orden([item('', 1)]) },
      { orden: orden([null]) },
      { orden: orden([item('A', 0)]) },
      { orden: orden([item('A', 1.5)]) },
      { orden: orden([item('A', '2')]) },
      { orden: orden([item('A', 1)], { clientCardCode: 'C/1' }) },
    ];
    for (const m of malos) {
      const r = await rechaza(m, 'VALIDATION_ERROR');
      expect(r.message).toMatch(/\S/);
    }
    expect(db.consultas).toEqual([]);
    expect(await guardarCargaEsperaCore({ fbDb: db.fbDb }, undefined, VDE)).toMatchObject({
      errorCode: 'VALIDATION_ERROR',
    });
  });
});

describe('qué filas se muestran', () => {
  const inventado = [{ sku: 'INVENTADO', q: 0, xVisto: 1 }];
  const clienteDeOtro = (modo, master = true) => {
    preparar({
      modo,
      pedidos: {
        sep: pedido('09', [bo('CANA1', 30), bo('REEL1', 8)], {
          orderNumber: 4321,
          assignedVendorUid: 'vde-2',
        }),
      },
    });
    estado.roles = {
      'vde-1': { role: 'vendedor', vendor: 'VDE UNO' },
      'vde-2': { role: 'vendedor', vendor: 'VDE DOS' },
    };
    if (master) {
      estado.client_applications = {
        alta: { status: 'approved', cardCodeSap: 'C100', assignedVendor: 'VDE DOS' },
      };
    }
  };

  it('nunca van ids ni números de pedido', async () => {
    preparar({ pedidos: { sep: pedido('09', [bo('CANA1', 45)], { orderNumber: 4321 }) } });
    const r = await rechaza({}, 'BO_DECISION_REQUIRED');
    expect(r.data.repetidos[0].origenes).toEqual([{ fecha: '2026-09-01T00:00:00.000Z', qty: 45 }]);
    expect(JSON.stringify(r)).not.toMatch(/pedidoId|orderNumber|4321/);
  });

  it('apagado, cliente de otro vendedor: rechaza sin ninguna fila', async () => {
    for (const master of [true, false]) {
      clienteDeOtro('apagado', master);
      const carga = orden([item('NADA1', 1)], {
        assignedVendorUid: 'vde-1',
        vendorAssigned: 'VDE UNO',
      });
      const r = await rechaza({ orden: carga, otros: inventado }, 'BO_DECISION_INVALID');
      expect(r.data).toBeUndefined();
      // Tiene 30 y manda 1: responde lo mismo que si acertara.
      expect(
        await rechaza({ decisiones: [dec(0, 20, 1)] }, 'BO_DECISION_INVALID')
      ).not.toHaveProperty('data');
      // Sin decisiones se guarda como hoy.
      expect((await guardar({})).ok).toBe(true);
    }
  });

  it('pantalla, cliente de otro vendedor: solo los repetidos, y puede terminar', async () => {
    clienteDeOtro('pantalla');
    const r = await rechaza({}, 'BO_DECISION_REQUIRED');
    expect(r.data).toMatchObject({ repetidos: [{ sku: 'CANA1', x: 30 }], otros: [] });
    expect(JSON.stringify(r)).not.toContain('REEL1');
    const invento = await rechaza(
      { decisiones: [dec(0, 40, 30)], otros: inventado },
      'BO_DECISION_INVALID'
    );
    expect(JSON.stringify(invento)).not.toContain('REEL1');
    expect((await guardar({ decisiones: [dec(0, 40, 30)] })).ok).toBe(true);
    expect(abiertas()[0].items[0].qty).toBe(10);
    clienteDeOtro('pantalla');
    expect(await guardar({ decisiones: [dec(0, 30, 30)] })).toMatchObject({
      ok: true,
      sinOrden: true,
    });
    expect(lineas('sep')).toEqual([
      ['BO', 30],
      ['BO', 8],
    ]);
  });

  it('su cliente, admin y gerente: ven todo, como hasta ahora', async () => {
    for (const auth of [
      { ...VDE, uid: 'vde-2' },
      { uid: 'adm-1', email: 'a@example.com', role: 'admin' },
      { uid: 'ger-1', email: 'g@example.com', role: 'gerente' },
    ]) {
      clienteDeOtro('pantalla');
      const r = await rechaza({}, 'BO_DECISION_REQUIRED', auth);
      expect(r.data.otros).toMatchObject([{ sku: 'REEL1', x: 8 }]);
    }
  });
});

describe('código de cliente', () => {
  it.each(['.', ' .. ', 'C/100', '__C100__', 100, {}])('%j: se rechaza', async (clientCardCode) => {
    const r = await rechaza(
      { orden: orden([item('REEL1', 1)], { clientCardCode }) },
      'VALIDATION_ERROR'
    );
    expect(r.message).toBe('El código del cliente no es válido.');
  });

  it.each(['', '  ', null, undefined])(
    '%j: es un cliente sin alta, se guarda',
    async (clientCardCode) => {
      const r = await guardar({ orden: orden([item('REEL1', 1)], { clientCardCode }) });
      expect(r.ok).toBe(true);
      expect(estado.revision_waitlist_locks).toBeUndefined();
    }
  );
});

it('apagado, cliente de otro vendedor: acertar lo que tiene responde igual que errarlo', async () => {
  preparar({
    modo: 'apagado',
    pedidos: { sep: pedido('09', [bo('CANA1', 45)], { assignedVendorUid: 'vde-2' }) },
  });
  for (const d of [dec(0, 20, 45), dec(0, 20, 44), dec(0, 55, 45), dec(0, 1, 1, 'OTRO')]) {
    expect(await rechaza({ decisiones: [d] }, 'BO_DECISION_INVALID')).not.toHaveProperty('data');
  }
});
