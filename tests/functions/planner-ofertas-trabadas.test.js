// Ofertas cerradas en SAP cuya orden no trae NumAtCard ni TargetType.
import { describe, expect, it } from 'vitest';
import { syncSapQuotationClosures } from '../../functions/core/sync-sap-quotation-closures-core.js';

const LISTA = 'app_config/planner_ofertas_revision';

function preparar({ ordenes = [], lista, hora = '2026-12-15T15:00:00Z', cerrado, falla }) {
  const docs = {
    'pedidos/a': {
      closedAt: cerrado ? '2026-12-10' : null,
      transferidoSAP: { docNum: 1, docEntry: 100, ...(cerrado && { closedManuallyInSap: true }) },
    },
    ...(lista && { [LISTA]: lista }),
  };
  const consultas = [];
  const doc = (ruta) => ({
    get: async () => ({ exists: !!docs[ruta], data: () => docs[ruta] }),
    set: async (v) => {
      docs[ruta] = v;
    },
    update: async (v) => {
      docs[ruta] = { ...docs[ruta], ...v };
    },
  });
  const responder = (b) => new Response(JSON.stringify(b));
  return {
    docs,
    consultas,
    deps: {
      now: () => new Date(hora),
      sapConfig: { url: 'https://sap.test', companyDB: 'd', userName: 'u', password: 'p' },
      fbDb: {
        doc,
        collection: () => ({
          where: (campo) => ({
            where() {
              return this;
            },
            get: async () => ({
              forEach: (f) =>
                (campo === 'closedAt') === !cerrado &&
                f({ id: 'a', data: () => docs['pedidos/a'] }),
            }),
          }),
        }),
      },
      fetch: async (u) => {
        const url = decodeURIComponent(String(u));
        consultas.push(url);
        if (url.endsWith('/Login'))
          return new Response('{}', { headers: { 'set-cookie': 'B1SESSION=s; path=/' } });
        if (url.endsWith('/Logout')) return new Response(null, { status: 204 });
        const cabecera = { DocEntry: 100, DocumentStatus: 'bost_Close', Cancelled: 'tNO' };
        if (url.includes('/Quotations('))
          return responder({
            ...cabecera,
            DocNum: 1,
            CardCode: 'C1',
            DocDate: '2026-12-01',
            DocumentLines: [{ LineNum: 0 }],
          });
        if (url.includes('/Quotations?')) return responder({ value: [cabecera] });
        if (url.includes('NumAtCard eq')) return responder({ value: [] });
        if (falla) return new Response('{}', { status: 500 });
        const desde = Number(url.match(/DocEntry gt (\d+)/)[1]);
        return responder({ value: ordenes.filter((o) => o.DocEntry > desde).slice(0, 20) });
      },
    },
  };
}
const orden = (de, oferta, x = {}) => ({
  DocEntry: de,
  DocNum: 20000 + de,
  DocumentLines: [{ BaseType: 23, BaseEntry: oferta, BaseLine: 0 }],
  ...x,
});
const ajenas = (n) => Array.from({ length: n }, (_, i) => orden(i + 1, 999));
const porCliente = (p) => p.consultas.filter((u) => u.includes("CardCode eq 'C1'")).length;

describe('ofertas trabadas', () => {
  it('encuentra la orden entre las del cliente, aunque esté en otra página', async () => {
    const p = preparar({ ordenes: [...ajenas(25), orden(70, 100)] });
    const r = await syncSapQuotationClosures(p.deps);
    expect(p.docs['pedidos/a']['transferidoSAP.orderDocEntry']).toBe(70);
    expect(r.errors).toBe(0);
    expect(p.docs[LISTA]?.items || []).toEqual([]);
  });

  it.each([
    ['sin orden', ajenas(3), 'sin_orden'],
    ['con la orden anulada', [orden(5, 100, { Cancelled: 'tYES' })], 'sin_orden'],
    ['con varias órdenes', [orden(5, 100), orden(6, 100)], 'varias_ordenes'],
  ])('%s: queda en la lista y el pedido no se toca', async (_n, ordenes, motivo) => {
    const p = preparar({ ordenes });
    const antes = structuredClone(p.docs['pedidos/a']);
    await syncSapQuotationClosures(p.deps);
    expect(p.docs['pedidos/a']).toEqual(antes);
    expect(p.docs[LISTA].items).toEqual([
      { pedidoId: 'a', sqDocNum: 1, motivo, revisadoAt: '2026-12-15T15:00:00.000Z' },
    ]);
  });

  it('no repite la búsqueda por cliente durante 6 horas', async () => {
    const lista = {
      items: [
        { pedidoId: 'a', sqDocNum: 1, motivo: 'sin_orden', revisadoAt: '2026-12-15T15:00:00.000Z' },
      ],
    };
    const pronto = preparar({ lista, hora: '2026-12-15T15:15:00Z' });
    await syncSapQuotationClosures(pronto.deps);
    expect(porCliente(pronto)).toBe(0);
    expect(pronto.docs[LISTA].items).toEqual(lista.items);
    const despues = preparar({ lista, hora: '2026-12-15T21:30:00Z', ordenes: [orden(5, 100)] });
    await syncSapQuotationClosures(despues.deps);
    expect(despues.docs['pedidos/a']['transferidoSAP.orderDocEntry']).toBe(5);
    expect(despues.docs[LISTA].items).toEqual([]);
  });

  it('un pedido ya cerrado y revisado no se vuelve a pedir durante 6 horas', async () => {
    const primera = preparar({ cerrado: true });
    await syncSapQuotationClosures(primera.deps);
    const lista = primera.docs[LISTA];
    expect(lista).toEqual({ items: [], cerradas: { a: '2026-12-15T15:00:00.000Z' } });

    const pronto = preparar({ cerrado: true, lista, hora: '2026-12-15T15:15:00Z' });
    await syncSapQuotationClosures(pronto.deps);
    expect(pronto.consultas.filter((u) => /Quotations|Orders/.test(u))).toEqual([]);
    expect(pronto.docs[LISTA]).toEqual(lista);

    const despues = preparar({ cerrado: true, lista, hora: '2026-12-15T21:30:00Z' });
    await syncSapQuotationClosures(despues.deps);
    expect(despues.docs[LISTA].cerradas).toEqual({ a: '2026-12-15T21:30:00.000Z' });
  });

  it('si SAP falla al revisarlo, se reintenta enseguida', async () => {
    const p = preparar({ cerrado: true, falla: true });
    await syncSapQuotationClosures(p.deps);
    expect(p.docs[LISTA]?.cerradas || {}).toEqual({});
  });
});
