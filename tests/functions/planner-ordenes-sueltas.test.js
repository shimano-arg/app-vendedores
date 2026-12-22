// Órdenes de SAP cargadas sin partir de la oferta: se sugieren y alguien confirma.
import { describe, expect, it } from 'vitest';
import { resolverSugerencia } from '../../functions/core/planner-ordenes-sueltas-core.js';
import { correr, ESTADO, FACTURAS, firestore, listo, orden, sap } from './planner-sync-fakes.js';

const LISTA = 'app_config/planner_ordenes_sugeridas';
const linea = (code, qty, x = {}) => ({ code, qty, qtyOpen: qty, state: 'confirmed', ...x });
const pedido = (lines, x = {}) => ({
  closedAt: null,
  clientCardCode: 'C1',
  transferidoSAP: { docEntry: 100, docNum: 5100 },
  lines,
  ...x,
});
const suelta = (de, items, x = {}) => ({
  DocEntry: de,
  DocNum: 20000 + de,
  DocDate: '2026-12-15',
  CardCode: 'C1',
  DocumentLines: items.map(([ItemCode, Quantity], LineNum) => ({
    LineNum,
    BaseType: -1,
    BaseEntry: null,
    ItemCode,
    Quantity,
  })),
  ...x,
});
const factura = (de, ordenDe, items) => ({
  DocEntry: de,
  DocNum: 30000 + de,
  DocDate: '2026-12-15',
  CardCode: 'C1',
  DocumentLines: items.map(([ItemCode, Quantity], n) => ({
    LineNum: n,
    BaseType: 17,
    BaseEntry: ordenDe,
    BaseLine: n,
    ItemCode,
    Quantity,
  })),
});
const items = (db) => db.datos.get(LISTA)?.items || [];
const resolver = (db, s, payload = {}, role = 'admin') =>
  resolverSugerencia(
    {
      fetch: s.fetch,
      sapConfig: { url: 'https://sap.test', companyDB: 'd', userName: 'u', password: 'p' },
      fbDb: db,
      now: () => new Date('2026-12-15T15:00:00Z'),
    },
    { pedidoId: 'a', orderDocEntry: 11, accion: 'vincular', ...payload },
    { uid: 'u1', role }
  );

describe('sugerir órdenes sueltas', () => {
  it('propone el pedido del mismo cliente que más se parece, sin vincularlo', async () => {
    const db = firestore({
      [ESTADO]: listo,
      'pedidos/a': pedido([linea('SKU1', 10), linea('SKU2', 4)]),
      'pedidos/b': pedido([linea('OTRO', 10)], { transferidoSAP: { docEntry: 101, docNum: 5101 } }),
      'pedidos/c': pedido([linea('SKU1', 10)], { clientCardCode: 'C2' }),
    });
    await correr(
      db,
      sap({
        ordenes: [
          suelta(11, [
            ['sku1', 10],
            ['SKU2', 2],
          ]),
        ],
      })
    );
    expect(items(db)).toEqual([
      {
        pedidoId: 'a',
        sqDocNum: 5100,
        orderDocEntry: 11,
        orderDocNum: 20011,
        iguales: 12,
        enOrden: 12,
        enOferta: 14,
        detectadaAt: '2026-12-15T15:00:00.000Z',
      },
    ]);
    expect(db.datos.get('pedidos/a').transferidoSAP.orderDocEntry).toBeUndefined();
  });

  it('no propone pedidos cerrados, con orden, facturados ni poco parecidos', async () => {
    const l = [linea('SKU1', 10)];
    const db = firestore({
      [ESTADO]: listo,
      'pedidos/cerrado': pedido(l, { closedAt: '2026-12-01' }),
      'pedidos/conOrden': pedido(l, { transferidoSAP: { docEntry: 1, orderDocEntry: 9 } }),
      'pedidos/facturado': pedido([linea('SKU1', 10, { qtyInvoiced: 3 })]),
      'pedidos/sinOferta': pedido(l, { transferidoSAP: null }),
      'pedidos/distinto': pedido([linea('SKU1', 1), linea('SKU9', 50)]),
      'pedidos/soloBackorder': pedido([linea('SKU1', 10, { state: 'BO' })]),
    });
    await correr(db, sap({ ordenes: [suelta(11, [['SKU1', 10]])] }));
    expect(items(db)).toEqual([]);
  });

  it('no propone una orden anulada, con oferta propia o ya usada', async () => {
    const db = firestore({
      [ESTADO]: listo,
      'pedidos/a': pedido([linea('SKU1', 10)]),
      'pedidos/b': pedido([], { transferidoSAP: { docEntry: 2, orderDocEntry: 13 } }),
    });
    await correr(
      db,
      sap({
        ordenes: [
          suelta(11, [['SKU1', 10]], { Cancelled: 'tYES' }),
          orden(12, 999, { CardCode: 'C1' }),
          suelta(13, [['SKU1', 10]]),
        ],
      })
    );
    expect(items(db)).toEqual([]);
  });

  it('la primera vez también mira las órdenes recientes que ya pasaron', async () => {
    const db = firestore({
      [ESTADO]: { lastOrderDocEntry: 500, lastPaymentDocEntry: 5 },
      'pedidos/a': pedido([linea('SKU1', 10)]),
    });
    await correr(db, sap({ ordenes: [suelta(490, [['SKU1', 10]])] }));
    expect(items(db).map((x) => x.orderDocEntry)).toEqual([490]);
    expect(db.datos.get(ESTADO)).toMatchObject({ lastOrderDocEntry: 500, sugeridasHasta: 500 });
  });
});

describe('resolver una sugerencia', () => {
  const base = async (facturas = []) => {
    const db = firestore({
      [ESTADO]: listo,
      [FACTURAS]: { mode: 'active', lastInvoiceDocEntry: 30 },
      'pedidos/a': pedido([linea('SKU1', 10)]),
      'pedidos/b': pedido([linea('SKU1', 10)], { transferidoSAP: { docEntry: 101, docNum: 5101 } }),
    });
    const ordenes = [suelta(11, [['SKU1', 10]])];
    await correr(db, sap({ ordenes }));
    expect(items(db)).toHaveLength(2);
    return { db, s: sap({ ordenes, facturas }), ordenes };
  };

  it('vincula el pedido elegido y retira esa orden de la lista', async () => {
    const { db, s } = await base();
    expect(await resolver(db, s)).toEqual({ ok: true });
    expect(db.datos.get('pedidos/a').transferidoSAP).toMatchObject({
      docEntry: 100,
      orderDocEntry: 11,
      orderDocNum: 20011,
      orderLinkedManually: { by: 'u1' },
    });
    expect(db.datos.get('pedidos/b').transferidoSAP.orderDocEntry).toBeUndefined();
    expect(items(db)).toEqual([]);
  });

  it('descartar retira solo esa propuesta y no toca pedidos', async () => {
    const { db, s } = await base();
    expect(await resolver(db, s, { accion: 'descartar' })).toEqual({ ok: true });
    expect(items(db).map((x) => x.pedidoId)).toEqual(['b']);
    expect(db.datos.get('pedidos/a').transferidoSAP.orderDocEntry).toBeUndefined();
    expect(s.pedidos).toEqual([]);
  });

  it.each(['vendedor', 'viewer', null])('rechaza el rol %s', async (rol) => {
    const { db, s } = await base();
    expect(await resolver(db, s, {}, rol)).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    expect(items(db)).toHaveLength(2);
  });

  it('rechaza lo que no está en la lista, datos rotos y pedidos que cambiaron', async () => {
    const { db, s } = await base();
    expect(await resolver(db, s, { orderDocEntry: 12 })).toMatchObject({ ok: false });
    expect(await resolver(db, s, { pedidoId: 'x/y' })).toMatchObject({ ok: false });
    expect(await resolver(db, s, { accion: 'otra' })).toMatchObject({ ok: false });
    db.datos.get('pedidos/a').closedAt = '2026-12-15';
    expect(await resolver(db, s)).toMatchObject({ ok: false });
    expect(db.datos.get('pedidos/a').transferidoSAP.orderDocEntry).toBeUndefined();
  });

  it('no vincula si SAP no responde o la orden se anuló', async () => {
    const { db, ordenes } = await base();
    const caido = sap({ ordenes, estado: { Orders: 500 } });
    expect(await resolver(db, caido)).toMatchObject({ errorCode: 'SAP_UNAVAILABLE' });
    const anulada = sap({ ordenes: [{ ...ordenes[0], Cancelled: 'tYES' }] });
    expect(await resolver(db, anulada)).toMatchObject({ errorCode: 'ORDER_CANCELLED' });
    expect(db.datos.get('pedidos/a').transferidoSAP.orderDocEntry).toBeUndefined();
  });

  it('una factura posterior llega al pedido por la orden vinculada', async () => {
    const { db, s, ordenes } = await base();
    await resolver(db, s);
    await correr(db, sap({ ordenes, facturas: [factura(31, 11, [['SKU1', 10]])] }));
    expect(db.datos.get('pedidos/a').lines[0].qtyInvoiced).toBe(10);
    expect(db.datos.get('pedidos/b').lines[0].qtyInvoiced).toBeUndefined();
  });

  it('una factura anterior al vínculo se vuelve a leer en la revisión completa', async () => {
    const facturas = [factura(31, 11, [['SKU1', 10]]), factura(32, 77, [['SKU1', 1]])];
    const { db, s, ordenes } = await base(facturas);
    await correr(db, sap({ ordenes, facturas }));
    expect(db.datos.get('pedidos/a').lines[0].qtyInvoiced).toBeUndefined();
    await resolver(db, s);
    expect(db.datos.get(FACTURAS).recheckInvoiceDocEntries).toEqual([31]);
    const { syncSapInvoices } = await import('../../functions/core/invoice-sync-core.js');
    await syncSapInvoices({
      fetch: sap({ ordenes, facturas }).fetch,
      sapConfig: { url: 'https://sap.test', companyDB: 'd', userName: 'u', password: 'p' },
      fbDb: db,
    });
    expect(db.datos.get('pedidos/a').lines[0].qtyInvoiced).toBe(10);
    expect(db.datos.get(FACTURAS).recheckInvoiceDocEntries).toEqual([]);
  });

  it('una orden hecha después desde la oferta reemplaza a la vinculada a mano', async () => {
    const { db, s, ordenes } = await base();
    await resolver(db, s);
    await correr(db, sap({ ordenes: [...ordenes, orden(14, 100)] }));
    expect(db.datos.get('pedidos/a').transferidoSAP).toMatchObject({ orderDocEntry: 14 });
    expect(db.datos.get('pedidos/a').transferidoSAP.orderLinkedManually).toBeNull();
  });
});

describe('quién puede resolver una sugerencia: manda quién creó el pedido', () => {
  // u1 es el interno que llama (o el admin/gerente, según el rol).
  const ROLES = {
    'roles/vde-pareja': { role: 'vendedor', internalPartnerUid: 'u1' },
    'roles/vde-ajeno': { role: 'vendedor', internalPartnerUid: 'u2' },
    'roles/u2': { role: 'interno' },
    'roles/gerente-1': { role: 'gerente' },
  };
  const conPedido = async (campos) => {
    const db = firestore({
      ...ROLES,
      [ESTADO]: listo,
      [FACTURAS]: { mode: 'active', lastInvoiceDocEntry: 30 },
      'pedidos/a': pedido([linea('SKU1', 10)], campos),
    });
    const ordenes = [suelta(11, [['SKU1', 10]])];
    await correr(db, sap({ ordenes }));
    expect(items(db)).toHaveLength(1);
    return { db, s: sap({ ordenes, facturas: [] }) };
  };
  const probar = async (campos, role, accion) => {
    const { db, s } = await conPedido(campos);
    const r = await resolver(db, s, { accion }, role);
    const vinculado = db.datos.get('pedidos/a').transferidoSAP.orderDocEntry === 11;
    return { r, vinculado, quedan: items(db).length };
  };

  for (const [caso, campos] of [
    ['propio', { ownerUid: 'u1' }],
    ['que cargó él para su vendedor', { ownerUid: 'vde-ajeno', cargadoPorUid: 'u1' }],
    ['de un vendedor de su pareja', { ownerUid: 'vde-pareja' }],
  ]) {
    it(`interno: vincula y descarta un pedido ${caso}`, async () => {
      expect(await probar(campos, 'interno', 'vincular')).toEqual({
        r: { ok: true },
        vinculado: true,
        quedan: 0,
      });
      expect(await probar(campos, 'interno', 'descartar')).toEqual({
        r: { ok: true },
        vinculado: false,
        quedan: 0,
      });
    });
  }

  for (const [caso, campos] of [
    ['de un vendedor de otra pareja', { ownerUid: 'vde-ajeno' }],
    [
      'que creó otro para un cliente de su pareja',
      { ownerUid: 'gerente-1', assignedVendorUid: 'vde-pareja' },
    ],
    ['sin dueño', {}],
  ]) {
    it(`interno: no vincula ni descarta un pedido ${caso}`, async () => {
      for (const accion of ['vincular', 'descartar']) {
        expect(await probar(campos, 'interno', accion)).toMatchObject({
          r: { ok: false, errorCode: 'INTERNO_FUERA_DE_PAREJA' },
          vinculado: false,
          quedan: 1,
        });
      }
    });
  }

  it('admin y gerente: resuelven el de cualquiera', async () => {
    for (const role of ['admin', 'gerente']) {
      expect((await probar({ ownerUid: 'vde-ajeno' }, role, 'vincular')).vinculado).toBe(true);
    }
  });

  it('vendedor y viewer: no resuelven ni el propio', async () => {
    for (const role of ['vendedor', 'viewer']) {
      expect(await probar({ ownerUid: 'u1' }, role, 'vincular')).toMatchObject({
        r: { ok: false, errorCode: 'PERMISSION_DENIED' },
        vinculado: false,
      });
    }
  });
});
