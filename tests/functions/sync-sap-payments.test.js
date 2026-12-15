import { describe, expect, it, vi } from 'vitest';
import {
  applyPaymentUpdate,
  handleSyncSapPayments,
} from '../../functions/core/sync-sap-payments-core.js';

// ---- Fake Firestore -------------------------------------------------------

function makeFakeFbDb(pedidos) {
  const store = new Map(pedidos.map((p) => [p.id, { ...p.data }]));
  const writes = [];
  return {
    _store: store,
    _writes: writes,
    doc(_path) {
      throw new Error('doc() no soportado en este test');
    },
    collection(name) {
      if (name !== 'pedidos') throw new Error('collection no soportada: ' + name);
      const chain = {
        where() {
          return chain;
        },
        async get() {
          const docs = Array.from(store.entries()).map(([id, data]) => ({ id, data: () => data }));
          return {
            forEach(cb) {
              docs.forEach(cb);
            },
          };
        },
        doc(id) {
          return {
            async update(patch) {
              const existing = store.get(id);
              if (!existing) throw new Error('doc no existe: ' + id);
              store.set(id, { ...existing, ...patch });
              writes.push({ id, patch });
            },
          };
        },
      };
      return chain;
    },
  };
}

// ---- Fake SAP fetch -------------------------------------------------------

/**
 * SL response mock. Devuelve de `invoicesByDocEntry` solo los DocEntry pedidos.
 * Simula login/logout con 204/200 respectivamente.
 */
function makeFakeFetch(invoicesByDocEntry, opts = {}) {
  const invoicesArr = Object.entries(invoicesByDocEntry)
    .map(([de, info]) => ({
      DocEntry: Number(de),
      DocTotal: info.docTotal,
      PaidToDate: info.paidToDate,
    }))
    .sort((a, b) => b.DocEntry - a.DocEntry);
  return async (url, init) => {
    const method = init?.method || 'GET';
    if (url.endsWith('/Login')) {
      return new Response(JSON.stringify({ SessionId: 'sess-test', SessionTimeout: 30 }), {
        status: 200,
        headers: { 'set-cookie': 'B1SESSION=sess-test; path=/' },
      });
    }
    if (url.endsWith('/Logout') && method === 'POST') {
      return new Response('', { status: 204 });
    }
    if (url.includes('/Invoices?')) {
      if (opts.falla) return new Response('{}', { status: 500 });
      const ids = [...decodeURIComponent(url).matchAll(/DocEntry eq (\d+)/g)].map((m) =>
        Number(m[1])
      );
      opts.pedidas?.push(ids);
      const page = invoicesArr.filter((d) => ids.includes(d.DocEntry)).slice(0, 20);
      return new Response(JSON.stringify({ value: page }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: 'unexpected url ' + url }), { status: 404 });
  };
}

function makeDeps(pedidos, invoicesByDocEntry, opts = {}) {
  return {
    fetch: makeFakeFetch(invoicesByDocEntry, opts),
    sapConfig: { url: 'https://sap.test:50000', companyDB: 'test', userName: 'u', password: 'p' },
    fbDb: makeFakeFbDb(pedidos),
    log: vi.fn(),
  };
}

// ---- Tests ---------------------------------------------------------------

describe('handleSyncSapPayments', () => {
  it('case 1: sin pedidos → skip cero-cost, no session', async () => {
    const deps = makeDeps([], {});
    const r = await handleSyncSapPayments(deps);
    expect(r.pedidosChecked).toBe(0);
    expect(r.invoicesScanned).toBe(0);
    expect(r.pedidosUpdated).toBe(0);
  });

  it('case 2: pedido con 1 invoice fully paid → paidStatus=paid + update', async () => {
    const pedidos = [
      {
        id: 'ped-1',
        data: { closedAt: null, sapLinkage: { appliedInvoiceDocEntries: [1001] } },
      },
    ];
    const invoices = { 1001: { docTotal: 500000, paidToDate: 500000 } };
    const deps = makeDeps(pedidos, invoices);
    const r = await handleSyncSapPayments(deps);
    expect(r.pedidosChecked).toBe(1);
    expect(r.pedidosUpdated).toBe(1);
    expect(r.pedidosPaidFull).toBe(1);
    const stored = deps.fbDb._store.get('ped-1');
    expect(stored.paidStatus).toBe('paid');
    expect(stored.paidAmount).toBe(500000);
    expect(stored.invoicedAmount).toBe(500000);
  });

  it('case 3: pedido con 2 invoices parcialmente pagas → paidStatus=partial', async () => {
    const pedidos = [
      {
        id: 'ped-2',
        data: { closedAt: null, sapLinkage: { appliedInvoiceDocEntries: [2001, 2002] } },
      },
    ];
    const invoices = {
      2001: { docTotal: 300000, paidToDate: 150000 },
      2002: { docTotal: 200000, paidToDate: 0 },
    };
    const deps = makeDeps(pedidos, invoices);
    const r = await handleSyncSapPayments(deps);
    expect(r.pedidosPaidPartial).toBe(1);
    const stored = deps.fbDb._store.get('ped-2');
    expect(stored.paidStatus).toBe('partial');
    expect(stored.paidAmount).toBe(150000);
    expect(stored.invoicedAmount).toBe(500000);
  });

  it('case 4: pedido con paidToDate=0 → paidStatus=null', async () => {
    const pedidos = [
      {
        id: 'ped-3',
        data: { closedAt: null, sapLinkage: { appliedInvoiceDocEntries: [3001] } },
      },
    ];
    const invoices = { 3001: { docTotal: 100000, paidToDate: 0 } };
    const deps = makeDeps(pedidos, invoices);
    const r = await handleSyncSapPayments(deps);
    expect(r.pedidosPaidFull).toBe(0);
    expect(r.pedidosPaidPartial).toBe(0);
    const stored = deps.fbDb._store.get('ped-3');
    expect(stored.paidStatus).toBe(null);
  });

  it('case 5: idempotencia — misma corrida 2 veces solo actualiza 1', async () => {
    const pedidos = [
      {
        id: 'ped-4',
        data: {
          closedAt: null,
          sapLinkage: { appliedInvoiceDocEntries: [4001] },
          invoicedAmount: 400000,
          paidAmount: 400000,
          paidStatus: 'paid',
          // v1282: fixture completo (incluye cobradoAt) para que el test
          // represente un pedido fully reconciled. Sin cobradoAt el fix v1282
          // dispara backfill del timestamp -> pedidosUpdated=1 (comportamiento
          // intencional, ver test 'v1282: pedido ya paid con cobradoAt faltante').
          cobradoAt: '2026-09-01T00:00:00.000Z',
        },
      },
    ];
    const invoices = { 4001: { docTotal: 400000, paidToDate: 400000 } };
    const deps = makeDeps(pedidos, invoices);
    const r = await handleSyncSapPayments(deps);
    // Ya está en el estado final → no update
    expect(r.pedidosUpdated).toBe(0);
    expect(r.pedidosPaidFull).toBe(1); // el count sigue reflejando el estado
  });

  it('case 6: SAP no devuelve una de las facturas (invoicesMissedInWindow > 0)', async () => {
    const pedidos = [
      {
        id: 'ped-5',
        data: { closedAt: null, sapLinkage: { appliedInvoiceDocEntries: [5001, 9999] } },
      },
    ];
    const invoices = { 5001: { docTotal: 100000, paidToDate: 50000 } };
    const deps = makeDeps(pedidos, invoices);
    const r = await handleSyncSapPayments(deps);
    expect(r.invoicesMissedInWindow).toBe(1);
    // Falta una de las dos: no se escribe un total a medias.
    expect(r.pedidosUpdated).toBe(0);
    expect(deps.fbDb._writes).toEqual([]);
  });

  it('case 7: pide solo las facturas de los pedidos, sin repetir y de a 20', async () => {
    const facturas = Array.from({ length: 25 }, (_, i) => 6001 + i);
    const con = (ids, x = {}) => ({
      closedAt: null,
      sapLinkage: { appliedInvoiceDocEntries: ids },
      ...x,
    });
    const pedidos = [
      { id: 'ped-6', data: con(facturas) },
      { id: 'ped-7', data: con([6001]) },
      {
        id: 'terminado',
        data: con([7000], {
          closedAt: 'x',
          closedReason: 'all_invoiced',
          paidStatus: 'paid',
        }),
      },
    ];
    const invoices = { 7000: { docTotal: 1, paidToDate: 1 }, 8000: { docTotal: 1, paidToDate: 1 } };
    for (const f of facturas) invoices[f] = { docTotal: 1000, paidToDate: 1000 };
    const pedidas = [];
    const deps = makeDeps(pedidos, invoices, { pedidas });
    const r = await handleSyncSapPayments(deps);
    expect(pedidas.map((x) => x.length)).toEqual([20, 5]);
    expect(pedidas.flat()).toEqual(facturas);
    expect(r.invoicesScanned).toBe(25);
    expect(deps.fbDb._store.get('ped-6').paidStatus).toBe('paid');
  });

  it('si SAP falla no se escribe nada', async () => {
    const pedidos = [
      { id: 'p', data: { closedAt: null, sapLinkage: { appliedInvoiceDocEntries: [1] } } },
    ];
    const deps = makeDeps(pedidos, {}, { falla: true });
    await expect(handleSyncSapPayments(deps)).rejects.toThrow('status=500');
    expect(deps.fbDb._writes).toEqual([]);
  });

  it('case 8: pedido sin appliedInvoiceDocEntries → no aparece en listPedidos', async () => {
    const pedidos = [
      {
        id: 'ped-with',
        data: { closedAt: null, sapLinkage: { appliedInvoiceDocEntries: [8001] } },
      },
      { id: 'ped-without', data: { closedAt: null, sapLinkage: {} } },
      { id: 'ped-null-linkage', data: { closedAt: null } },
    ];
    const invoices = { 8001: { docTotal: 100, paidToDate: 100 } };
    const deps = makeDeps(pedidos, invoices);
    const r = await handleSyncSapPayments(deps);
    expect(r.pedidosChecked).toBe(1);
  });

  it('case 9: tolerancia $1 en paidStatus (paidToDate == docTotal - 0.5)', async () => {
    const pedidos = [
      {
        id: 'ped-tol',
        data: { closedAt: null, sapLinkage: { appliedInvoiceDocEntries: [9001] } },
      },
    ];
    const invoices = { 9001: { docTotal: 100000, paidToDate: 99999.5 } };
    const deps = makeDeps(pedidos, invoices);
    const r = await handleSyncSapPayments(deps);
    // 99999.5 >= 100000 - 1 → paid
    expect(r.pedidosPaidFull).toBe(1);
  });

  it('case 10: applyPaymentUpdate directo con invoiceMap manual', async () => {
    const deps = makeDeps(
      [{ id: 'ped-x', data: { sapLinkage: { appliedInvoiceDocEntries: [111, 222] } } }],
      {}
    );
    const invoiceMap = new Map([
      [111, { docTotal: 200, paidToDate: 100 }],
      [222, { docTotal: 300, paidToDate: 300 }],
    ]);
    const data = deps.fbDb._store.get('ped-x');
    const r = await applyPaymentUpdate(deps, 'ped-x', data, invoiceMap);
    expect(r.updated).toBe(true);
    expect(r.invoicedAmount).toBe(500);
    expect(r.paidAmount).toBe(400);
    expect(r.paidStatus).toBe('partial');
  });

  // v1042 (2026-09-23): fix invoice consolidada — split proporcional
  it('case 11 (v1042): invoice compartida por 2 pedidos → split proporcional al netAmountArs', async () => {
    // Simula caso real MUNDO ESTURION: 2 pedidos con invoice 33815 compartida.
    // Ped1 net=20.667.600, Ped2 net=9.965.000. Invoice docTotal=$21.536.159.
    // Split esperado: Ped1 68% ($14.6M), Ped2 32% ($7.0M). Total = $21.5M (no $43M).
    const pedidos = [
      {
        id: 'ped-esturion-1',
        data: {
          closedAt: null,
          netAmountArs: 20667600,
          sapLinkage: { appliedInvoiceDocEntries: [33815] },
        },
      },
      {
        id: 'ped-esturion-2',
        data: {
          closedAt: null,
          netAmountArs: 9965000,
          sapLinkage: { appliedInvoiceDocEntries: [33815] },
        },
      },
    ];
    const invoices = { 33815: { docTotal: 21536159.4, paidToDate: 21536159.4 } };
    const deps = makeDeps(pedidos, invoices);
    await handleSyncSapPayments(deps);
    const p1 = deps.fbDb._store.get('ped-esturion-1');
    const p2 = deps.fbDb._store.get('ped-esturion-2');
    // Verificar split (tolerancia 1 peso por floating point).
    const expected1 = 21536159.4 * (20667600 / (20667600 + 9965000));
    const expected2 = 21536159.4 * (9965000 / (20667600 + 9965000));
    expect(p1.paidAmount).toBeCloseTo(expected1, 0);
    expect(p2.paidAmount).toBeCloseTo(expected2, 0);
    // Suma debe reconstruir el total (no duplicar).
    expect(p1.paidAmount + p2.paidAmount).toBeCloseTo(21536159.4, 0);
  });

  it('case 12 (v1042): pedido sin netAmountArs cuando invoice compartida → split parejo (fallback 50/50)', async () => {
    const pedidos = [
      { id: 'ped-a', data: { closedAt: null, sapLinkage: { appliedInvoiceDocEntries: [999] } } },
      { id: 'ped-b', data: { closedAt: null, sapLinkage: { appliedInvoiceDocEntries: [999] } } },
    ];
    const invoices = { 999: { docTotal: 100000, paidToDate: 50000 } };
    const deps = makeDeps(pedidos, invoices);
    await handleSyncSapPayments(deps);
    const a = deps.fbDb._store.get('ped-a');
    const b = deps.fbDb._store.get('ped-b');
    expect(a.paidAmount).toBe(25000);
    expect(b.paidAmount).toBe(25000);
    expect(a.invoicedAmount).toBe(50000);
    expect(b.invoicedAmount).toBe(50000);
  });

  // Planner Kanban (Bug #2a — "cuánto tiempo lleva en Cobrado"):
  // la primera vez que detectamos paidStatus=paid|partial, escribir `cobradoAt`.
  // Preserva la primera fecha ante ajustes posteriores (idempotente).
  it('TIMESTAMP cobradoAt: pedido sin paidStatus → tras sync queda con paidStatus=paid y cobradoAt seteado', async () => {
    const pedidos = [
      {
        id: 'ped-cobrado-1',
        data: { closedAt: null, sapLinkage: { appliedInvoiceDocEntries: [8001] } },
      },
    ];
    const invoices = { 8001: { docTotal: 100000, paidToDate: 100000 } };
    const deps = makeDeps(pedidos, invoices);
    const t0 = Date.now();
    await handleSyncSapPayments(deps);
    const t1 = Date.now();
    const stored = deps.fbDb._store.get('ped-cobrado-1');
    expect(stored.paidStatus).toBe('paid');
    expect(typeof stored.cobradoAt).toBe('string');
    expect(stored.cobradoAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const parsed = Date.parse(stored.cobradoAt);
    expect(parsed).toBeGreaterThanOrEqual(t0);
    expect(parsed).toBeLessThanOrEqual(t1);
  });

  it('TIMESTAMP cobradoAt: segunda corrida con paidStatus ya seteado NO cambia cobradoAt', async () => {
    const existingCobradoAt = '2026-09-15T10:00:00.000Z';
    const pedidos = [
      {
        id: 'ped-cobrado-2',
        data: {
          closedAt: null,
          sapLinkage: { appliedInvoiceDocEntries: [8002] },
          invoicedAmount: 100000,
          paidAmount: 50000,
          paidStatus: 'partial',
          cobradoAt: existingCobradoAt,
        },
      },
    ];
    // Ajuste posterior: ahora quedó fully paid. Debe actualizar monto/status pero
    // NO sobrescribir cobradoAt.
    const invoices = { 8002: { docTotal: 100000, paidToDate: 100000 } };
    const deps = makeDeps(pedidos, invoices);
    await handleSyncSapPayments(deps);
    const stored = deps.fbDb._store.get('ped-cobrado-2');
    expect(stored.paidStatus).toBe('paid');
    expect(stored.paidAmount).toBe(100000);
    expect(stored.cobradoAt).toBe(existingCobradoAt);
  });

  it('TIMESTAMP cobradoAt: paidStatus=partial también setea cobradoAt (primera señal de cobro)', async () => {
    const pedidos = [
      {
        id: 'ped-cobrado-3',
        data: { closedAt: null, sapLinkage: { appliedInvoiceDocEntries: [8003] } },
      },
    ];
    const invoices = { 8003: { docTotal: 100000, paidToDate: 30000 } };
    const deps = makeDeps(pedidos, invoices);
    await handleSyncSapPayments(deps);
    const stored = deps.fbDb._store.get('ped-cobrado-3');
    expect(stored.paidStatus).toBe('partial');
    expect(typeof stored.cobradoAt).toBe('string');
  });

  it('TIMESTAMP cobradoAt: paidStatus=null NO setea cobradoAt', async () => {
    const pedidos = [
      {
        id: 'ped-cobrado-4',
        data: { closedAt: null, sapLinkage: { appliedInvoiceDocEntries: [8004] } },
      },
    ];
    const invoices = { 8004: { docTotal: 100000, paidToDate: 0 } };
    const deps = makeDeps(pedidos, invoices);
    await handleSyncSapPayments(deps);
    const stored = deps.fbDb._store.get('ped-cobrado-4');
    expect(stored.paidStatus).toBe(null);
    expect(stored.cobradoAt).toBeUndefined();
  });

  // v1255 (2026-10-19): bug CUDC201XG. Al pasar paidStatus=paid, lineas
  // state=confirmed/ASIG con qtyOpen>0 deben cerrarse (SAP ya terminó, app
  // tenía linea colgada que inflaba el modal Backorder del CRM).
  it('v1255: paid=full con 1 linea state=confirmed qtyOpen>0 → la cierra y queda registrada', async () => {
    const pedidos = [
      {
        id: 'ped-fatechi-mock',
        data: {
          closedAt: null,
          sapLinkage: { appliedInvoiceDocEntries: [55555] },
          lines: [
            {
              code: 'CUDC201XG',
              state: 'confirmed',
              qty: 6,
              qtyOpen: 3,
              qtyInvoiced: 3,
              qtyCancelled: 0,
            },
            {
              code: 'OTRO',
              state: 'invoiced',
              qty: 10,
              qtyOpen: 0,
              qtyInvoiced: 10,
              qtyCancelled: 0,
            },
          ],
        },
      },
    ];
    const invoices = { 55555: { docTotal: 100000, paidToDate: 100000 } };
    const deps = makeDeps(pedidos, invoices);
    const r = await handleSyncSapPayments(deps);
    expect(r.pedidosPaidFull).toBe(1);
    expect(r.linesClosedStale).toBe(1);
    expect(r.pedidosWithStaleClosure).toBe(1);
    const stored = deps.fbDb._store.get('ped-fatechi-mock');
    expect(stored.paidStatus).toBe('paid');
    expect(stored.lines[0].state).toBe('closed_stale');
    expect(stored.lines[0].qtyOpen).toBe(0);
    expect(stored.lines[0].qtyCancelled).toBe(3);
    expect(stored.lines[0].qty).toBe(6); // qty original preservada
    expect(stored.lines[0].qtyInvoiced).toBe(3); // facturadas preservadas
    expect(stored.lines[1].state).toBe('invoiced'); // otra linea intacta
    expect(stored.staleLinesClosedAt).toBeDefined();
    expect(stored.staleLinesLog).toHaveLength(1);
    expect(stored.staleLinesLog[0].closed[0].code).toBe('CUDC201XG');
  });

  it('v1255: pedido YA cobrado (paid) con lineas colgadas → cleanup en segunda pasada (sin cambio amounts)', async () => {
    // Pedido ya tiene paidStatus='paid', amounts no van a cambiar.
    // Sin la fix: changed=false → skip → lineas quedan colgadas para siempre.
    // Con la fix: closure corre igual → cierra las lineas.
    const pedidos = [
      {
        id: 'ped-ya-paid-pero-colgado',
        data: {
          closedAt: null,
          paidStatus: 'paid',
          invoicedAmount: 100000,
          paidAmount: 100000,
          cobradoAt: '2026-09-01T00:00:00.000Z',
          sapLinkage: { appliedInvoiceDocEntries: [66666] },
          lines: [{ code: 'X', state: 'confirmed', qty: 2, qtyOpen: 2, qtyCancelled: 0 }],
        },
      },
    ];
    const invoices = { 66666: { docTotal: 100000, paidToDate: 100000 } };
    const deps = makeDeps(pedidos, invoices);
    const r = await handleSyncSapPayments(deps);
    expect(r.linesClosedStale).toBe(1);
    const stored = deps.fbDb._store.get('ped-ya-paid-pero-colgado');
    expect(stored.lines[0].state).toBe('closed_stale');
    expect(stored.lines[0].qtyOpen).toBe(0);
    // cobradoAt NO se re-escribe (preserva fecha original)
    expect(stored.cobradoAt).toBe('2026-09-01T00:00:00.000Z');
    // paidStatus permanece
    expect(stored.paidStatus).toBe('paid');
  });

  it('v1255: paid=full + state=BO qtyOpen>0 → NO cierra el BO (backorder legitimo)', async () => {
    const pedidos = [
      {
        id: 'ped-with-bo-real',
        data: {
          closedAt: null,
          sapLinkage: { appliedInvoiceDocEntries: [77777] },
          lines: [{ code: 'X-BO-REAL', state: 'BO', qty: 5, qtyOpen: 5, qtyCancelled: 0 }],
        },
      },
    ];
    const invoices = { 77777: { docTotal: 50000, paidToDate: 50000 } };
    const deps = makeDeps(pedidos, invoices);
    const r = await handleSyncSapPayments(deps);
    expect(r.pedidosPaidFull).toBe(1);
    expect(r.linesClosedStale).toBe(0);
    const stored = deps.fbDb._store.get('ped-with-bo-real');
    expect(stored.lines[0].state).toBe('BO'); // BO intacto
    expect(stored.lines[0].qtyOpen).toBe(5);
  });

  // v1282 (2026-10-20): fix cobradoAt faltante en pedidos paid pre-v1035.
  // Agent #3 post-deploy v1281 detecto 155 pedidos paid=full sin cobradoAt
  // porque applyPaymentUpdate solo lo escribia dentro del bloque
  // `if (amountsChanged)` que nunca aplicaba para pedidos ya paid estables.
  it('v1282: pedido ya paid con cobradoAt faltante → se backfillea sin tocar amounts', async () => {
    const pedidos = [
      {
        id: 'ped-paid-sin-cobradoAt',
        data: {
          closedAt: null,
          paidStatus: 'paid',
          invoicedAmount: 100000,
          paidAmount: 100000,
          // cobradoAt NO esta
          sapLinkage: { appliedInvoiceDocEntries: [12345] },
          lines: [
            { code: 'OK', state: 'invoiced', qty: 1, qtyOpen: 0, qtyInvoiced: 1, qtyCancelled: 0 },
          ],
        },
      },
    ];
    const invoices = { 12345: { docTotal: 100000, paidToDate: 100000 } };
    const deps = makeDeps(pedidos, invoices);
    const r = await handleSyncSapPayments(deps);
    expect(r.pedidosUpdated).toBe(1);
    const stored = deps.fbDb._store.get('ped-paid-sin-cobradoAt');
    expect(stored.cobradoAt).toBeDefined();
    expect(stored.cobradoAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // amounts no cambiaron
    expect(stored.invoicedAmount).toBe(100000);
    expect(stored.paidAmount).toBe(100000);
    expect(stored.paidStatus).toBe('paid');
  });

  it('v1282: segunda corrida con cobradoAt ya seteado → NO toca cobradoAt (idempotente)', async () => {
    const originalCobradoAt = '2026-09-01T00:00:00.000Z';
    const pedidos = [
      {
        id: 'ped-paid-con-cobradoAt',
        data: {
          closedAt: null,
          paidStatus: 'paid',
          invoicedAmount: 100000,
          paidAmount: 100000,
          cobradoAt: originalCobradoAt,
          sapLinkage: { appliedInvoiceDocEntries: [12346] },
          lines: [
            { code: 'OK', state: 'invoiced', qty: 1, qtyOpen: 0, qtyInvoiced: 1, qtyCancelled: 0 },
          ],
        },
      },
    ];
    const invoices = { 12346: { docTotal: 100000, paidToDate: 100000 } };
    const deps = makeDeps(pedidos, invoices);
    await handleSyncSapPayments(deps);
    const stored = deps.fbDb._store.get('ped-paid-con-cobradoAt');
    expect(stored.cobradoAt).toBe(originalCobradoAt);
  });

  it('case 13 (v1042): invoice NO compartida sigue funcionando 1:1 sin fracción', async () => {
    const pedidos = [
      {
        id: 'ped-solo',
        data: {
          closedAt: null,
          netAmountArs: 500000,
          sapLinkage: { appliedInvoiceDocEntries: [77777] },
        },
      },
    ];
    const invoices = { 77777: { docTotal: 500000, paidToDate: 500000 } };
    const deps = makeDeps(pedidos, invoices);
    await handleSyncSapPayments(deps);
    const p = deps.fbDb._store.get('ped-solo');
    expect(p.paidAmount).toBe(500000);
    expect(p.invoicedAmount).toBe(500000);
    expect(p.paidStatus).toBe('paid');
  });
});
