// Consulta rápida del Planner: pide a SAP solo lo nuevo y toca solo esos pedidos.
import { describe, expect, it, vi } from 'vitest';
import { correr, ESTADO, FACTURAS, firestore, listo, orden, sap } from './planner-sync-fakes.js';

describe('consulta rápida del Planner', () => {
  it('la primera vez solo anota desde dónde seguir', async () => {
    const db = firestore({ 'pedidos/a': { transferidoSAP: { docEntry: 1 } } });
    await correr(db, sap({ ordenes: [orden(50, 1)], pagos: [{ DocEntry: 9 }] }));
    expect(db.datos.get(ESTADO)).toMatchObject({ lastOrderDocEntry: 50, lastPaymentDocEntry: 9 });
    expect(db.escritos).not.toContain('pedidos/a');
  });

  it('una orden nueva mueve solo su pedido, aunque no traiga NumAtCard', async () => {
    const db = firestore({
      [ESTADO]: listo,
      [FACTURAS]: { mode: 'active', lastInvoiceDocEntry: 0 },
      'pedidos/a': { closedAt: null, transferidoSAP: { docNum: 1, docEntry: 100 } },
      'pedidos/b': { closedAt: null, transferidoSAP: { docNum: 2, docEntry: 200 } },
    });
    const r = await correr(db, sap({ ordenes: [orden(11, 100)] }));
    expect(r.ordenes).toBe(1);
    expect(db.datos.get('pedidos/a').transferidoSAP).toMatchObject({
      docEntry: 100,
      orderDocEntry: 11,
      orderDocNum: 20011,
    });
    expect(db.escritos.filter((x) => x.startsWith('pedidos/'))).toEqual(['pedidos/a']);
    expect(db.datos.get(ESTADO).lastOrderDocEntry).toBe(11);
  });

  it('ignora órdenes anuladas y ofertas que apuntan a más de un pedido', async () => {
    const db = firestore({
      [ESTADO]: listo,
      'pedidos/a': { transferidoSAP: { docEntry: 100 } },
      'pedidos/b': { transferidoSAP: { docEntry: 200 } },
      'pedidos/c': { transferidoSAP: { docEntry: 200 } },
    });
    await correr(db, sap({ ordenes: [orden(11, 100, { Cancelled: 'tYES' }), orden(12, 200)] }));
    expect(db.escritos.filter((x) => x.startsWith('pedidos/'))).toEqual([]);
    expect(db.datos.get(ESTADO).lastOrderDocEntry).toBe(12);
  });

  it('no pisa la orden que el pedido ya tiene', async () => {
    const db = firestore({
      [ESTADO]: listo,
      'pedidos/a': { transferidoSAP: { docEntry: 100, orderDocEntry: 7, orderDocNum: 20007 } },
    });
    await correr(db, sap({ ordenes: [orden(11, 100)] }));
    expect(db.datos.get('pedidos/a').transferidoSAP.orderDocEntry).toBe(7);
  });

  it('reabre un pedido que se había dado por cerrado y tiene orden', async () => {
    const db = firestore({
      [ESTADO]: listo,
      'pedidos/a': {
        closedAt: '2026-12-14',
        closedReason: 'sap_manual_close',
        closedBy: 'cf-auto/syncSapQuotationClosures',
        transferidoSAP: { docEntry: 100, closedManuallyInSap: true },
      },
    });
    await correr(db, sap({ ordenes: [orden(11, 100)] }));
    expect(db.datos.get('pedidos/a')).toMatchObject({
      closedAt: null,
      transferidoSAP: { orderDocEntry: 11 },
    });
  });

  it('una factura nueva pasa el pedido a facturado, con su importe', async () => {
    const db = firestore({
      [ESTADO]: listo,
      [FACTURAS]: { mode: 'active', lastInvoiceDocEntry: 30 },
      'pedidos/a': {
        closedAt: null,
        transferidoSAP: { docEntry: 100, orderDocEntry: 10 },
        lines: [{ code: 'SKU1', qty: 2, qtyOpen: 2, state: 'confirmed' }],
      },
    });
    const factura = {
      DocEntry: 31,
      DocTotal: 121,
      PaidToDate: 0,
      DocumentLines: [
        { LineNum: 0, BaseType: 17, BaseEntry: 10, BaseLine: 0, ItemCode: 'SKU1', Quantity: 2 },
      ],
    };
    await correr(db, sap({ ordenes: [orden(10, 100)], facturas: [factura] }));
    expect(db.datos.get('pedidos/a').lines[0].qtyInvoiced).toBe(2);
    expect(db.datos.get('pedidos/a')).toMatchObject({ invoicedAmount: 121, paidStatus: null });
    expect(db.datos.get(FACTURAS).lastInvoiceDocEntry).toBe(31);
  });

  it('un cobro nuevo actualiza solo los pedidos de esa factura', async () => {
    const pedido = (f) => ({
      closedAt: null,
      netAmountArs: 100,
      sapLinkage: { appliedInvoiceDocEntries: [f] },
    });
    const db = firestore({ [ESTADO]: listo, 'pedidos/a': pedido(40), 'pedidos/b': pedido(41) });
    const r = await correr(
      db,
      sap({
        facturas: [
          { DocEntry: 40, DocTotal: 121, PaidToDate: 121 },
          { DocEntry: 41, DocTotal: 121, PaidToDate: 0 },
        ],
        pagos: [{ DocEntry: 6, PaymentInvoices: [{ DocEntry: 40, InvoiceType: 'it_Invoice' }] }],
      })
    );
    expect(r.cobros).toBe(1);
    expect(db.datos.get('pedidos/a').paidStatus).toBe('paid');
    expect(db.escritos).not.toContain('pedidos/b');
    expect(db.datos.get(ESTADO).lastPaymentDocEntry).toBe(6);
  });

  it('si no puede leer los importes, el cobro queda para el minuto siguiente', async () => {
    const db = firestore({
      [ESTADO]: listo,
      'pedidos/a': { closedAt: null, sapLinkage: { appliedInvoiceDocEntries: [40] } },
    });
    const pagos = [{ DocEntry: 6, PaymentInvoices: [{ DocEntry: 40, InvoiceType: 'it_Invoice' }] }];
    const r = await correr(db, sap({ pagos, estado: { Invoices: 500 } }));
    expect(r.errores.join()).toContain('Invoices por DocEntry status=500');
    expect(db.datos.get(ESTADO).lastPaymentDocEntry).toBe(5);
    await correr(db, sap({ pagos, facturas: [{ DocEntry: 40, DocTotal: 10, PaidToDate: 10 }] }));
    expect(db.datos.get('pedidos/a').paidStatus).toBe('paid');
    expect(db.datos.get(ESTADO).lastPaymentDocEntry).toBe(6);
  });

  it('una factura compartida se reparte igual que en la revisión completa', async () => {
    const pedido = (neto, x = {}) => ({
      closedAt: null,
      netAmountArs: neto,
      sapLinkage: { appliedInvoiceDocEntries: [40] },
      ...x,
    });
    const db = firestore({
      [ESTADO]: listo,
      'pedidos/a': pedido(100),
      'pedidos/b': pedido(300),
      'pedidos/baja': pedido(600, { closedAt: '2026-12-01', closedReason: 'sap_manual_close' }),
    });
    await correr(
      db,
      sap({
        facturas: [{ DocEntry: 40, DocTotal: 400, PaidToDate: 400 }],
        pagos: [{ DocEntry: 6, PaymentInvoices: [{ DocEntry: 40, InvoiceType: 'it_Invoice' }] }],
      })
    );
    expect(db.datos.get('pedidos/a').paidAmount).toBe(100);
    expect(db.datos.get('pedidos/b').paidAmount).toBe(300);
    expect(db.escritos).not.toContain('pedidos/baja');
  });

  it('si SAP no deja consultar cobros, el resto sigue y no insiste cada minuto', async () => {
    const db = firestore({ [ESTADO]: listo, 'pedidos/a': { transferidoSAP: { docEntry: 100 } } });
    const opciones = { ordenes: [orden(11, 100)], estado: { IncomingPayments: 400 } };
    const r = await correr(db, sap(opciones));
    expect(r.ordenes).toBe(1);
    const otra = sap(opciones);
    await correr(db, otra);
    expect(otra.pedidos.some((u) => u.includes('IncomingPayments'))).toBe(false);
  });

  it('si falla el ingreso a SAP, espera antes de volver a probar', async () => {
    const db = firestore({ [ESTADO]: listo });
    await correr(db, sap({ estado: { Login: 401 } }));
    const otra = sap();
    await correr(db, otra);
    expect(otra.pedidos).toEqual([]);
    await correr(db, otra, { now: () => new Date('2026-12-15T15:11:00Z') });
    expect(otra.pedidos.length).toBeGreaterThan(0);
  });

  it('sin novedades usa una sola sesión, no escribe y casi no lee', async () => {
    const pedidos = Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [`pedidos/p${i}`, { closedAt: null }])
    );
    const db = firestore({
      ...pedidos,
      [ESTADO]: listo,
      [FACTURAS]: { mode: 'active', lastInvoiceDocEntry: 30 },
    });
    const s = sap({
      ordenes: [orden(10, 1)],
      facturas: [{ DocEntry: 30 }],
      pagos: [{ DocEntry: 5 }],
    });
    await correr(db, s);
    expect(s.pedidos.filter((u) => u.endsWith('/Login'))).toHaveLength(1);
    expect(s.pedidos).toHaveLength(5);
    expect(db.escritos).toEqual([]);
    expect(db.leidos()).toBeLessThanOrEqual(4);
  });
});

describe('consulta rápida del Planner con sesión reusada (mejora de velocidad 4)', () => {
  const sesion = (opts = {}) => {
    const devueltas = [];
    return {
      devueltas,
      tomar: vi.fn(async () => {
        if (opts.falla) throw new Error('SL login failed status=401');
        return { cookie: 'B1SESSION=g; ROUTEID=.n1', nueva: false };
      }),
      devolver: vi.fn(async (s, ok) => devueltas.push(ok)),
    };
  };
  const llamadas = (s, fin) => s.pedidos.filter((u) => u.endsWith(fin)).length;

  it('no hace Login ni Logout y devuelve la sesión sana', async () => {
    const db = firestore({ [ESTADO]: listo });
    const s = sap();
    const ses = sesion();
    await correr(db, s, { sesion: ses });
    expect(llamadas(s, '/Login')).toBe(0);
    expect(llamadas(s, '/Logout')).toBe(0);
    expect(ses.devueltas).toEqual([true]);
  });

  it('si hubo errores con SAP, la devuelve para descartar', async () => {
    const db = firestore({ [ESTADO]: listo });
    const ses = sesion();
    const r = await correr(db, sap({ estado: { Orders: 401 } }), { sesion: ses });
    expect(r.errores.length).toBeGreaterThan(0);
    expect(ses.devueltas).toEqual([false]);
  });

  it('si no puede abrir sesión, sigue aplicando el freno esperarHasta', async () => {
    const db = firestore({ [ESTADO]: listo });
    const r = await correr(db, sap(), { sesion: sesion({ falla: true }) });
    expect(r.errores[0]).toContain('401');
    expect(db.datos.get(ESTADO).esperarHasta).toBeGreaterThan(Date.parse('2026-12-15T15:00:00Z'));
  });
});
