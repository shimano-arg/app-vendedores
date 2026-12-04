import { describe, expect, it, vi } from 'vitest';
import {
  fetchClosedQuotationStatuses,
  fetchClosedQuotations,
  fetchQuotationsWithDerivedOrder,
  listCandidatePedidos,
  selectCandidatesForClosedSet,
  syncSapQuotationClosures,
} from '../../functions/core/sync-sap-quotation-closures-core.js';

// ---- Fake Firestore -------------------------------------------------------

function makeFbDb(pedidos) {
  const store = new Map(Object.entries(pedidos).map(([id, data]) => [id, { ...data }]));
  const writes = [];
  return {
    _store: store,
    _writes: writes,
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
      };
      return chain;
    },
    doc(path) {
      const id = path.replace(/^pedidos\//, '');
      return {
        async get() {
          const data = store.get(id);
          return { exists: !!data, data: () => data };
        },
        async update(patch) {
          const existing = store.get(id) || {};
          // Soporta dot-notation ("transferidoSAP.orderDocEntry") como
          // sub-field merge (same behavior que Firestore Admin update()).
          const merged = { ...existing };
          for (const [k, v] of Object.entries(patch)) {
            if (k.includes('.')) {
              const [top, sub] = k.split('.', 2);
              merged[top] = { ...(merged[top] || {}), [sub]: v };
            } else {
              merged[k] = v;
            }
          }
          store.set(id, merged);
          writes.push({ id, patch });
        },
      };
    },
  };
}

// ---- Fake SAP SL fetch ----------------------------------------------------

function makeFetch({
  closedQuotations = [],
  ordersWithBase = [],
  numAtCardMapping = {},
  quotationDetails = {},
  orderDetails = {},
  numAtCardThrows = false,
} = {}) {
  return async (url, init) => {
    const method = init?.method || 'GET';
    if (url.endsWith('/Login')) {
      return new Response(JSON.stringify({ SessionId: 's', SessionTimeout: 30 }), {
        status: 200,
        headers: { 'set-cookie': 'B1SESSION=s; path=/' },
      });
    }
    if (url.endsWith('/Logout') && method === 'POST') {
      return new Response('', { status: 204 });
    }
    if (url.includes('/Quotations?')) {
      const skipMatch = url.match(/\$skip=(\d+)/);
      const skip = skipMatch ? parseInt(skipMatch[1], 10) : 0;
      const page = closedQuotations.slice(skip, skip + 20);
      return new Response(JSON.stringify({ value: page }), { status: 200 });
    }
    const quotationMatch = url.match(/\/Quotations\((\d+)\)/);
    if (quotationMatch) {
      const detail = {
        DocEntry: Number(quotationMatch[1]),
        DocumentStatus: 'bost_Close',
        Cancelled: 'tNO',
        DocumentLines: [{ LineNum: 0, TargetType: -1 }],
        ...(quotationDetails[quotationMatch[1]] || {}),
      };
      return new Response(JSON.stringify(detail), { status: 200 });
    }
    const orderMatch = url.match(/\/Orders\((\d+)\)/);
    if (orderMatch) {
      const detail = orderDetails[orderMatch[1]] || {
        DocEntry: Number(orderMatch[1]),
        DocumentLines: [],
      };
      return new Response(JSON.stringify(detail), { status: 200 });
    }
    if (url.includes('/Orders?')) {
      // v1102: filter NumAtCard eq 'pedidoId' — anti-race guard.
      const decoded = decodeURIComponent(url);
      const nacMatch = decoded.match(/NumAtCard\s+eq\s+'([^']+)'/);
      if (nacMatch) {
        if (numAtCardThrows) throw new Error('NumAtCard unavailable');
        const pedidoId = nacMatch[1];
        const so = numAtCardMapping[pedidoId];
        const value = so ? [so] : [];
        return new Response(JSON.stringify({ value }), { status: 200 });
      }
      // Fallback: reverse scan (v1095 legacy — usado por tests de
      // fetchQuotationsWithDerivedOrder).
      const skipMatch = url.match(/\$skip=(\d+)/);
      const skip = skipMatch ? parseInt(skipMatch[1], 10) : 0;
      const page = ordersWithBase.slice(skip, skip + 20);
      return new Response(JSON.stringify({ value: page }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: 'unexpected ' + url }), { status: 404 });
  };
}

function makeDeps(pedidos, sapMock = {}, extra = {}) {
  return {
    fetch: makeFetch(sapMock),
    sapConfig: { url: 'https://sap.test:50000', companyDB: 'test', userName: 'u', password: 'p' },
    fbDb: makeFbDb(pedidos),
    log: vi.fn(),
    closedLookahead: 100,
    batchSize: 100,
    now: () => new Date('2026-09-29T15:00:00Z'),
    ...extra,
  };
}

// ---- Tests ----------------------------------------------------------------

describe('listCandidatePedidos', () => {
  it('excluye pedidos ya con orderDocEntry (SO ya asociada)', async () => {
    const deps = makeDeps({
      A: { closedAt: null, transferidoSAP: { docEntry: 100 } },
      B: { closedAt: null, transferidoSAP: { docEntry: 200, orderDocEntry: 999 } },
    });
    const c = await listCandidatePedidos(deps, 100);
    expect(c.map((x) => x.id)).toEqual(['A']);
  });

  it('incluye pedidos ya marcados closedManuallyInSap para race-victim recheck (v1102)', async () => {
    const deps = makeDeps({
      A: { closedAt: null, transferidoSAP: { docEntry: 100, closedManuallyInSap: true } },
      B: { closedAt: null, transferidoSAP: { docEntry: 200 } },
    });
    const c = await listCandidatePedidos(deps, 100);
    // v1102: A entra como candidato con alreadyClosed=true — el handler hará
    // recheck vía NumAtCard y salvará el pedido si fue race victim de v1095.
    const ids = c.map((x) => x.id).sort();
    expect(ids).toEqual(['A', 'B']);
    const A = c.find((x) => x.id === 'A');
    expect(A.alreadyClosed).toBe(true);
    const B = c.find((x) => x.id === 'B');
    expect(B.alreadyClosed).toBe(false);
  });

  it('excluye pedidos con paidStatus=paid o partial', async () => {
    const deps = makeDeps({
      A: { closedAt: null, transferidoSAP: { docEntry: 100 }, paidStatus: 'paid' },
      B: { closedAt: null, transferidoSAP: { docEntry: 200 }, paidStatus: 'partial' },
      C: { closedAt: null, transferidoSAP: { docEntry: 300 } },
    });
    const c = await listCandidatePedidos(deps, 100);
    expect(c.map((x) => x.id)).toEqual(['C']);
  });

  it('excluye pedidos con líneas facturadas (qtyInvoiced>0)', async () => {
    const deps = makeDeps({
      A: {
        closedAt: null,
        transferidoSAP: { docEntry: 100 },
        lines: [{ qtyInvoiced: 5 }],
      },
      B: { closedAt: null, transferidoSAP: { docEntry: 200 }, lines: [{ qtyInvoiced: 0 }] },
    });
    const c = await listCandidatePedidos(deps, 100);
    expect(c.map((x) => x.id)).toEqual(['B']);
  });
});

describe('selección contra el lote cerrado de SAP', () => {
  it('prioriza una SQ cerrada que estaba detrás de 100 candidatas abiertas', () => {
    const candidates = Array.from({ length: 101 }, (_, i) => ({
      id: `p${i}`,
      sqDocEntry: 1000 + i,
    }));
    const selected = selectCandidatesForClosedSet(candidates, new Set([1100]), 100);
    expect(selected[0]).toMatchObject({ id: 'p100', sqDocEntry: 1100 });
    expect(selected).toHaveLength(100);
  });
});

describe('fetchClosedQuotations', () => {
  it('devuelve Set con DocEntry de SQs bost_Close', async () => {
    const deps = makeDeps(
      {},
      {
        closedQuotations: [
          { DocEntry: 100, DocumentStatus: 'bost_Close', Cancelled: 'tNO' },
          { DocEntry: 200, DocumentStatus: 'bost_Close', Cancelled: 'tNO' },
        ],
      }
    );
    const res = await fetchClosedQuotations({ cookie: 'x' }, deps, 100);
    expect(res.ok).toBe(true);
    expect(res.closedSet.has(100)).toBe(true);
    expect(res.closedSet.has(200)).toBe(true);
    expect(res.scanned).toBe(2);
  });

  it('filtra client-side por status Cancelled=tYES', async () => {
    const deps = makeDeps(
      {},
      {
        closedQuotations: [
          { DocEntry: 100, DocumentStatus: 'bost_Close', Cancelled: 'tNO' },
          { DocEntry: 200, DocumentStatus: 'bost_Close', Cancelled: 'tYES' },
        ],
      }
    );
    const res = await fetchClosedQuotations({ cookie: 'x' }, deps, 100);
    expect(res.closedSet.has(100)).toBe(true);
    expect(res.closedSet.has(200)).toBe(false);
  });

  it('rechaza una paginación que repite la misma página', async () => {
    const page = Array.from({ length: 20 }, (_, i) => ({
      DocEntry: 9000 + i,
      DocumentStatus: 'bost_Close',
      Cancelled: 'tNO',
    }));
    const deps = makeDeps({}, { closedQuotations: [...page, ...page] });
    const res = await fetchClosedQuotations({ cookie: 'x' }, deps, 40);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('repeated page');
  });

  it('marca truncated y el mínimo del lote al alcanzar el lookahead', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({
      DocEntry: 2000 - i,
      DocumentStatus: 'bost_Close',
      Cancelled: 'tNO',
    }));
    const deps = makeDeps({}, { closedQuotations: rows });
    const res = await fetchClosedQuotations({ cookie: 'x' }, deps, 40);
    expect(res.ok).toBe(true);
    expect(res.truncated).toBe(true);
    expect(res.minDocEntry).toBe(1961);
  });
});

describe('fetchClosedQuotationStatuses', () => {
  it('consulta DocEntry concretos para SQs fuera del lookahead', async () => {
    const deps = makeDeps({});
    const res = await fetchClosedQuotationStatuses({ cookie: 'x' }, deps, [840]);
    expect(res.errors).toEqual([]);
    expect(res.closedSet.has(840)).toBe(true);
  });
});

describe('fetchQuotationsWithDerivedOrder (v1095 anti-race)', () => {
  it('devuelve Set con SQ docEntries que YA tienen SO derivada (BaseType=23)', async () => {
    const deps = makeDeps(
      {},
      {
        ordersWithBase: [
          { DocEntry: 500, DocumentLines: [{ BaseType: 23, BaseEntry: 100 }] },
          { DocEntry: 501, DocumentLines: [{ BaseType: 23, BaseEntry: 200 }] },
        ],
      }
    );
    const res = await fetchQuotationsWithDerivedOrder({ cookie: 'x' }, deps, 100);
    expect(res.ok).toBe(true);
    expect(res.derivedSqSet.has(100)).toBe(true);
    expect(res.derivedSqSet.has(200)).toBe(true);
  });

  it('ignora líneas con BaseType != 23', async () => {
    const deps = makeDeps(
      {},
      {
        ordersWithBase: [
          {
            DocEntry: 500,
            DocumentLines: [
              { BaseType: 17, BaseEntry: 999 }, // SO desde SO? no relevante
              { BaseType: 23, BaseEntry: 100 },
            ],
          },
        ],
      }
    );
    const res = await fetchQuotationsWithDerivedOrder({ cookie: 'x' }, deps, 100);
    expect(res.derivedSqSet.has(100)).toBe(true);
    expect(res.derivedSqSet.has(999)).toBe(false);
  });
});

describe('syncSapQuotationClosures — SOLEDAD race regression', () => {
  it('Calcatelli fixture: repara cierre guardado cuando NumAtCard no devuelve la SO', async () => {
    const deps = makeDeps(
      {
        p840: {
          closedAt: '2026-12-03T00:00:00.000Z',
          closedReason: 'sap_manual_close',
          closedBy: 'cf-auto/syncSapQuotationClosures',
          transferidoSAP: { docEntry: 2000690, closedManuallyInSap: true },
          lines: [{ code: 'SKU-840', qty: 16, qtyInvoiced: 0 }],
        },
      },
      {
        closedQuotations: [{ DocEntry: 2000690, DocumentStatus: 'bost_Close', Cancelled: 'tNO' }],
        // La búsqueda por NumAtCard no es prueba de ausencia.
        numAtCardMapping: {},
        quotationDetails: {
          2000690: {
            DocEntry: 2000690,
            DocumentLines: [
              { LineNum: 0, ItemCode: 'SKU-840', TargetType: 17, TargetEntry: 21296 },
            ],
          },
        },
        orderDetails: {
          21296: {
            DocEntry: 21296,
            DocNum: 21296,
            DocumentLines: [
              { LineNum: 0, ItemCode: 'SKU-840', BaseType: 23, BaseEntry: 2000690, BaseLine: 0 },
            ],
          },
        },
      }
    );
    const result = await syncSapQuotationClosures(deps);
    const p = deps.fbDb._store.get('p840');
    expect(result.closedInApp).toBe(0);
    expect(p.closedAt).toBeNull();
    expect(p.closedReason).toBeNull();
    expect(p.transferidoSAP.orderDocEntry).toBe(21296);
    expect(p.transferidoSAP.sapClosureHistory[0].evidence).toMatchObject({
      sqDocEntry: 2000690,
      soDocEntry: 21296,
    });
  });

  it('consulta NumAtCard fallida queda pendiente y nunca marca cierre manual', async () => {
    const deps = makeDeps(
      { p: { closedAt: null, transferidoSAP: { docEntry: 2000690 } } },
      {
        closedQuotations: [{ DocEntry: 2000690, DocumentStatus: 'bost_Close', Cancelled: 'tNO' }],
        numAtCardThrows: true,
      }
    );
    const result = await syncSapQuotationClosures(deps);
    expect(result.closedInApp).toBe(0);
    expect(result.errors).toBe(1);
    expect(deps.fbDb._store.get('p').closedReason).toBeUndefined();
  });

  it('con TargetType ausente, verifica la orden por BaseType/BaseEntry/BaseLine', async () => {
    const deps = makeDeps(
      { p840: { closedAt: null, transferidoSAP: { docEntry: 2000690 } } },
      {
        closedQuotations: [{ DocEntry: 2000690, DocumentStatus: 'bost_Close', Cancelled: 'tNO' }],
        numAtCardMapping: {
          p840: {
            DocEntry: 21296,
            DocumentLines: [{ LineNum: 0, BaseType: 23, BaseEntry: 2000690, BaseLine: 0 }],
          },
        },
        quotationDetails: {
          2000690: {
            DocEntry: 2000690,
            // Forma observada en respuestas SL: la línea no trae TargetType.
            DocumentLines: [{ LineNum: 0, ItemCode: 'SKU-840' }],
          },
        },
      }
    );
    const result = await syncSapQuotationClosures(deps);
    expect(result.errors).toBe(0);
    expect(deps.fbDb._store.get('p840').transferidoSAP.orderDocEntry).toBe(21296);
  });

  it('no convierte TargetType ausente sin orden verificable en cierre manual', async () => {
    const deps = makeDeps(
      { p840: { closedAt: null, transferidoSAP: { docEntry: 2000690 } } },
      {
        closedQuotations: [{ DocEntry: 2000690, DocumentStatus: 'bost_Close', Cancelled: 'tNO' }],
        quotationDetails: {
          2000690: {
            DocEntry: 2000690,
            DocumentLines: [{ LineNum: 0, ItemCode: 'SKU-840' }],
          },
        },
      }
    );
    const result = await syncSapQuotationClosures(deps);
    expect(result.closedInApp).toBe(0);
    expect(result.errors).toBe(1);
    expect(deps.fbDb._store.get('p840').closedReason).toBeUndefined();
  });

  it('consulta una SQ histórica debajo del límite configurado sin resetear otro cursor', async () => {
    const recentClosed = Array.from({ length: 100 }, (_, i) => ({
      DocEntry: 10000 + i,
      DocumentStatus: 'bost_Close',
      Cancelled: 'tNO',
    }));
    const deps = makeDeps(
      { old: { closedAt: null, transferidoSAP: { docEntry: 840 } } },
      {
        closedQuotations: recentClosed,
        quotationDetails: {
          840: { DocEntry: 840, DocumentLines: [{ LineNum: 0, TargetType: -1 }] },
        },
      },
      { closedLookahead: 100 }
    );
    const result = await syncSapQuotationClosures(deps);
    expect(result.closedInApp).toBe(1);
    expect(deps.fbDb._store.get('old').closedReason).toBe('sap_manual_close');
  });

  it('destino de línea no soportado o incompleto queda pendiente, nunca manual', async () => {
    for (const documentLine of [
      { LineNum: 0, TargetType: 13, TargetEntry: 99001 },
      { LineNum: 0, TargetType: 17 },
    ]) {
      const deps = makeDeps(
        { p: { closedAt: null, transferidoSAP: { docEntry: 2000690 } } },
        {
          closedQuotations: [{ DocEntry: 2000690, DocumentStatus: 'bost_Close', Cancelled: 'tNO' }],
          quotationDetails: { 2000690: { DocEntry: 2000690, DocumentLines: [documentLine] } },
        }
      );
      const result = await syncSapQuotationClosures(deps);
      expect(result.closedInApp).toBe(0);
      expect(result.errors).toBe(1);
      expect(deps.fbDb._store.get('p').closedReason).toBeUndefined();
    }
  });

  it('cierre manual registrado por script se conserva cuando SAP confirma que no hay destino', async () => {
    const deps = makeDeps(
      {
        p: {
          closedAt: '2026-12-03T00:00:00.000Z',
          closedReason: 'sap_manual_close',
          closedBy: 'script/close-manual-sap-sqs-2026-09-23',
          transferidoSAP: { docEntry: 2000690, closedManuallyInSap: true },
        },
      },
      {
        closedQuotations: [{ DocEntry: 2000690, DocumentStatus: 'bost_Close', Cancelled: 'tNO' }],
        quotationDetails: {
          2000690: { DocEntry: 2000690, DocumentLines: [{ LineNum: 0, TargetType: -1 }] },
        },
      }
    );
    await syncSapQuotationClosures(deps);
    const p = deps.fbDb._store.get('p');
    expect(p.closedAt).toBe('2026-12-03T00:00:00.000Z');
    expect(p.closedBy).toBe('script/close-manual-sap-sqs-2026-09-23');
  });

  it('NO cierra SQs que están bost_Close por conversion a SO (anti-race v1095)', async () => {
    const deps = makeDeps(
      {
        // SOLEDAD: SQ 2000241 (docEntry 51942 → simplificado a 100)
        // fue convertida a SO 20056 (docEntry 500)
        soledad: {
          closedAt: null,
          transferidoSAP: { docEntry: 100, docNum: 2000241 },
          clientName: 'SOLEDAD SANCHEZ',
        },
        // Otra SQ genuinamente cerrada manualmente (sin SO)
        cancelada: {
          closedAt: null,
          transferidoSAP: { docEntry: 200, docNum: 2000242 },
          clientName: 'CLIENTE CANCELADO',
        },
      },
      {
        closedQuotations: [
          { DocEntry: 100, DocumentStatus: 'bost_Close', Cancelled: 'tNO' }, // SOLEDAD
          { DocEntry: 200, DocumentStatus: 'bost_Close', Cancelled: 'tNO' }, // CANCELADO
        ],
        // v1102: anti-race por NumAtCard — SOLEDAD tiene SO derivada, CANCELADO no.
        numAtCardMapping: {
          soledad: {
            DocEntry: 500,
            DocNum: 20056,
            DocumentLines: [{ LineNum: 0, BaseType: 23, BaseEntry: 100, BaseLine: 0 }],
          },
        },
        quotationDetails: {
          100: { DocEntry: 100, DocumentLines: [{ LineNum: 0, TargetType: 17, TargetEntry: 500 }] },
          200: { DocEntry: 200, DocumentLines: [{ LineNum: 0, TargetType: -1 }] },
        },
      }
    );
    const result = await syncSapQuotationClosures(deps);
    expect(result.checked).toBe(2);
    expect(result.closedInApp).toBe(1); // solo CANCELADO cerrado, SOLEDAD race-victim salvage
    expect(deps.fbDb._store.get('soledad').closedAt).toBeNull();
    expect(deps.fbDb._store.get('soledad').closedReason).toBeUndefined();
    // v1102: SOLEDAD ahora se salva poblando orderDocEntry automáticamente.
    expect(deps.fbDb._store.get('soledad').transferidoSAP.orderDocEntry).toBe(500);
    expect(deps.fbDb._store.get('soledad').transferidoSAP.orderDocNum).toBe(20056);
    expect(deps.fbDb._store.get('cancelada').closedAt).not.toBeNull();
    expect(deps.fbDb._store.get('cancelada').closedReason).toBe('sap_manual_close');
  });

  it('sigue cerrando cuando no hay órdenes derivadas (comportamiento pre-v1095 preservado)', async () => {
    const deps = makeDeps(
      {
        pedidoA: {
          closedAt: null,
          transferidoSAP: { docEntry: 100 },
        },
      },
      {
        closedQuotations: [{ DocEntry: 100, DocumentStatus: 'bost_Close', Cancelled: 'tNO' }],
        ordersWithBase: [], // NO hay orders — cierre manual genuino
        quotationDetails: {
          100: { DocEntry: 100, DocumentLines: [{ LineNum: 0, TargetType: -1 }] },
        },
      }
    );
    const result = await syncSapQuotationClosures(deps);
    expect(result.closedInApp).toBe(1);
    expect(deps.fbDb._store.get('pedidoA').closedReason).toBe('sap_manual_close');
  });
});
