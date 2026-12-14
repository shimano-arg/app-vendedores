// Planner: facturas y cobros que no llegaban a la tarjeta.
import { describe, expect, it } from 'vitest';
import { syncSapInvoices } from '../../functions/core/invoice-sync-core.js';
import { handleSyncSapPayments } from '../../functions/core/sync-sap-payments-core.js';

const BORRAR = '<campo borrado>';
const ESTADO = 'app_config/sap_sync_state';

function fakeDb(docs) {
  const store = new Map(Object.entries(docs));
  const aplicar = (path, patch) => {
    const next = structuredClone(store.get(path) || {});
    for (const [k, v] of Object.entries(patch)) {
      const [a, b] = k.split('.');
      if (b) next[a] = { ...(next[a] || {}), [b]: v };
      else next[a] = v;
    }
    store.set(path, next);
  };
  const ref = (path) => ({
    path,
    get: async () => ({ exists: store.has(path), data: () => store.get(path) }),
    set: async (d) => aplicar(path, d),
    update: async (d) => aplicar(path, d),
  });
  return {
    store,
    doc: ref,
    collection: (c) => ({
      doc: (id) => ref(`${c}/${id}`),
      where: (campo, op, valor) => ({
        get: async () => {
          const hits = [...store]
            .filter(([p]) => p.startsWith(`${c}/`))
            .filter(([, d]) => {
              const v = campo.split('.').reduce((o, k) => o?.[k], d) ?? null;
              return op === 'in' ? valor.includes(v) : v === valor;
            })
            .map(([p, d]) => ({ id: p.split('/')[1], data: () => d }));
          return { forEach: (f) => hits.forEach(f) };
        },
      }),
    }),
    runTransaction: (fn) =>
      fn({ get: (r) => r.get(), update: (r, d) => r.update(d), set: (r, d) => r.set(d) }),
  };
}

/** rutas: fragmento de URL -> body | status numérico */
function fakeDeps(docs, rutas) {
  const pedidas = [];
  return {
    pedidas,
    FieldValue: { delete: () => BORRAR }, // como en producción
    fbDb: fakeDb(docs),
    sapConfig: { url: 'https://sap.test', companyDB: 'D', userName: 'U', password: 'P' },
    fetch: async (url) => {
      const u = decodeURIComponent(url);
      pedidas.push(u);
      const r = (body, status = 200) => new Response(JSON.stringify(body), { status });
      if (u.endsWith('/Login'))
        return new Response('{"SessionId":"s"}', {
          headers: { 'set-cookie': 'B1SESSION=s; path=/' },
        });
      if (u.endsWith('/Logout')) return new Response(null, { status: 204 });
      for (const [frag, body] of Object.entries(rutas)) {
        if (u.includes(frag)) return typeof body === 'number' ? r({}, body) : r(body);
      }
      return r({ value: [] });
    },
  };
}

const factura = (DocEntry) => ({
  DocEntry,
  DocNum: 500,
  DocDate: '2026-12-03T00:00:00Z',
  DocumentLines: [
    { LineNum: 0, ItemCode: 'SKU-A', Quantity: 2, BaseType: 17, BaseEntry: 70, BaseLine: 0 },
  ],
});
const orden = {
  DocEntry: 70,
  DocumentLines: [{ LineNum: 0, ItemCode: 'SKU-A', BaseType: 23, BaseEntry: 900 }],
};
const colgado = () => ({
  closedAt: '2026-12-02T19:52:22Z',
  closedReason: 'sap_manual_close',
  closedBy: 'cf-auto/syncSapQuotationClosures',
  transferidoSAP: { docEntry: 900, docNum: 900, closedManuallyInSap: true },
  lines: [
    { code: 'SKU-A', state: 'confirmed', qty: 2, qtyOpen: 2, qtyInvoiced: 0 },
    { code: 'SKU-B', state: 'BO', qty: 1, qtyOpen: 1, qtyInvoiced: 0 },
  ],
});

describe('facturas que el sync ya había pasado de largo', () => {
  it('recupera una factura anterior al cursor y destraba la tarjeta', async () => {
    const deps = fakeDeps(
      {
        [ESTADO]: { mode: 'active', lastInvoiceDocEntry: 100, recheckInvoiceDocEntries: [50] },
        'pedidos/P1': colgado(),
      },
      { '/Invoices(50)': factura(50), '/Orders(70)': orden }
    );
    await syncSapInvoices(deps);

    const p = deps.fbDb.store.get('pedidos/P1');
    expect(p.closedReason).toBe(BORRAR);
    expect(p.lines[0]).toMatchObject({ qtyInvoiced: 2, state: 'invoiced' });
    expect(p.lines[1]).toMatchObject({ state: 'BO', qtyOpen: 1 });
    expect(p.closedAt).toBeNull();
    expect(p.firstInvoicedAt).toBe('2026-12-03T00:00:00.000Z');
    const st = deps.fbDb.store.get(ESTADO);
    expect(st.recheckInvoiceDocEntries).toEqual([]);
    expect(st.lastInvoiceDocEntry).toBe(100); // el cursor no retrocede
  });

  it('si SAP falla al leer la orden, la factura queda anotada para reintentar', async () => {
    const docs = {
      [ESTADO]: { mode: 'active', lastInvoiceDocEntry: 40 },
      'pedidos/P1': colgado(),
    };
    const rutas = { '/Invoices?': { value: [factura(50)] }, '/Orders(70)': 500 };
    const deps = fakeDeps(docs, rutas);
    const r = await syncSapInvoices(deps);
    expect(r.orphans[0].reason).toBe('so_fetch_failed');
    expect(deps.fbDb.store.get(ESTADO)).toMatchObject({
      lastInvoiceDocEntry: 50,
      recheckInvoiceDocEntries: [50],
    });

    rutas['/Invoices?'] = { value: [] };
    rutas['/Invoices(50)'] = factura(50);
    rutas['/Orders(70)'] = orden;
    await syncSapInvoices(deps);
    expect(deps.fbDb.store.get('pedidos/P1').lines[0].qtyInvoiced).toBe(2);
    expect(deps.fbDb.store.get(ESTADO).recheckInvoiceDocEntries).toEqual([]);
  });

  it('una factura anulada sale de la lista sin tocar el pedido', async () => {
    const deps = fakeDeps(
      {
        [ESTADO]: { mode: 'active', lastInvoiceDocEntry: 100, recheckInvoiceDocEntries: [50] },
        'pedidos/P1': colgado(),
      },
      { '/Invoices(50)': { ...factura(50), Cancelled: 'tYES' }, '/Orders(70)': orden }
    );
    await syncSapInvoices(deps);
    expect(deps.fbDb.store.get('pedidos/P1')).toEqual(colgado());
    expect(deps.fbDb.store.get(ESTADO).recheckInvoiceDocEntries).toEqual([]);
  });
});

describe('cobros', () => {
  const facturado = (extra = {}) => ({
    closedAt: '2026-12-01T00:00:00Z',
    closedReason: 'all_invoiced',
    totalAmountArs: 100,
    sapLinkage: { appliedInvoiceDocEntries: [50] },
    lines: [{ code: 'SKU-A', state: 'invoiced', qty: 2, qtyOpen: 0, qtyInvoiced: 2 }],
    ...extra,
  });
  const lista = (rows) => ({ '/Invoices?': { value: rows } });

  it('un pedido facturado por completo pasa a Cobrado', async () => {
    const deps = fakeDeps(
      { 'pedidos/P1': facturado() },
      lista([{ DocEntry: 50, DocTotal: 100, PaidToDate: 100 }])
    );
    await handleSyncSapPayments(deps);
    expect(deps.fbDb.store.get('pedidos/P1')).toMatchObject({
      paidStatus: 'paid',
      closedReason: 'all_invoiced',
    });
  });

  it('busca puntualmente la factura que quedó fuera de las últimas 2.000', async () => {
    const deps = fakeDeps(
      { 'pedidos/P1': facturado() },
      {
        '/Invoices(50)': { DocEntry: 50, DocTotal: 100, PaidToDate: 100 },
        ...lista([{ DocEntry: 9000, DocTotal: 1, PaidToDate: 0 }]),
      }
    );
    await handleSyncSapPayments(deps);
    expect(deps.fbDb.store.get('pedidos/P1').paidStatus).toBe('paid');
  });

  it('una tarjeta cobrada no retrocede si SAP no devuelve su factura', async () => {
    const antes = facturado({
      closedAt: null,
      closedReason: null,
      paidStatus: 'paid',
      paidAmount: 100,
      invoicedAmount: 100,
      cobradoAt: 'x',
    });
    const deps = fakeDeps(
      { 'pedidos/P1': antes },
      lista([{ DocEntry: 9000, DocTotal: 1, PaidToDate: 0 }])
    );
    await handleSyncSapPayments(deps);
    expect(deps.fbDb.store.get('pedidos/P1')).toEqual(antes);
  });

  it('factura compartida entre un pedido abierto y uno cerrado: reparte el monto', async () => {
    const deps = fakeDeps(
      {
        'pedidos/P1': facturado(),
        'pedidos/P2': facturado({ closedAt: null, closedReason: null, totalAmountArs: 300 }),
      },
      lista([{ DocEntry: 50, DocTotal: 400, PaidToDate: 400 }])
    );
    await handleSyncSapPayments(deps);
    expect(deps.fbDb.store.get('pedidos/P1').invoicedAmount).toBe(100);
    expect(deps.fbDb.store.get('pedidos/P2').invoicedAmount).toBe(300);
  });
});
