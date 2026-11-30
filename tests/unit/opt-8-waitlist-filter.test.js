// @ts-check
// R10 §11 Opt 8 (2026-11-30): tests para el prototipo waitlist closedAt
// server-filter con feature flag. Puro: no toca Firestore real — usa un
// fake fluent query builder que captura las llamadas .where/.orderBy.
//
// Objetivos:
//  1. Feature flag OFF (default) → listener usa query legacy sin where.
//  2. Feature flag ON → listener usa query con where(closedAt,==,null).
//  3. Shadow comparison: con backfill completo, el resultado filtrado
//     cliente-side debe coincidir entre modo legacy y modo server-filter.
//  4. Guards defensivos del lector de flag.

import { describe, expect, it } from 'vitest';
import { shouldIncludeWaitlistDoc } from '../../src/pure/waitlist-filter.js';
import {
  applyClientFilter,
  buildWaitlistQuery,
  isWaitlistClosedFilterEnabled,
  WAITLIST_CLOSED_FILTER_FLAG,
} from '../../src/pure/waitlist-query-builder.js';

/**
 * Fake fluent query builder que captura la cadena de llamadas.
 * Replica la API minima de firebase.firestore().collection(...).where(...).orderBy(...).
 */
function makeFakeFbDb() {
  const calls = [];
  const makeChain = (base) => ({
    __kind: base.__kind,
    __path: base.__path,
    __chain: base.__chain,
    where(field, op, value) {
      calls.push({ type: 'where', field, op, value });
      const next = {
        __kind: 'query',
        __path: base.__path,
        __chain: base.__chain.concat([{ type: 'where', field, op, value }]),
      };
      return makeChain(next);
    },
    orderBy(field, dir) {
      calls.push({ type: 'orderBy', field, dir });
      const next = {
        __kind: 'query',
        __path: base.__path,
        __chain: base.__chain.concat([{ type: 'orderBy', field, dir }]),
      };
      return makeChain(next);
    },
  });
  const fbDb = {
    collection(path) {
      calls.push({ type: 'collection', path });
      return makeChain({ __kind: 'collection', __path: path, __chain: [] });
    },
  };
  return { fbDb, calls };
}

describe('R10 §11 Opt 8 — isWaitlistClosedFilterEnabled', () => {
  it('phase0 null/undefined → false (defensivo)', () => {
    expect(isWaitlistClosedFilterEnabled(null)).toBe(false);
    expect(isWaitlistClosedFilterEnabled(undefined)).toBe(false);
  });

  it('phase0 sin featureFlags → false', () => {
    expect(isWaitlistClosedFilterEnabled({})).toBe(false);
    expect(isWaitlistClosedFilterEnabled({ featureFlags: null })).toBe(false);
    expect(isWaitlistClosedFilterEnabled({ featureFlags: 'nope' })).toBe(false);
  });

  it('flag ausente → false (default OFF)', () => {
    expect(isWaitlistClosedFilterEnabled({ featureFlags: {} })).toBe(false);
  });

  it('flag seteado en false → false', () => {
    expect(isWaitlistClosedFilterEnabled({ featureFlags: { waitlist_closed_filter: false } })).toBe(
      false
    );
  });

  it('flag seteado en truthy non-boolean → false (estricto)', () => {
    // El flag debe ser *estrictamente* true para activarse. Esto evita
    // activaciones accidentales por typos tipo "true" (string).
    expect(
      isWaitlistClosedFilterEnabled({ featureFlags: { waitlist_closed_filter: 'true' } })
    ).toBe(false);
    expect(isWaitlistClosedFilterEnabled({ featureFlags: { waitlist_closed_filter: 1 } })).toBe(
      false
    );
  });

  it('flag seteado en true → true', () => {
    expect(isWaitlistClosedFilterEnabled({ featureFlags: { waitlist_closed_filter: true } })).toBe(
      true
    );
  });

  it('expone el nombre del flag como constante', () => {
    expect(WAITLIST_CLOSED_FILTER_FLAG).toBe('waitlist_closed_filter');
  });
});

describe('R10 §11 Opt 8 — buildWaitlistQuery', () => {
  it('fbDb invalido → null (defensivo)', () => {
    expect(buildWaitlistQuery(null)).toBeNull();
    expect(buildWaitlistQuery(undefined)).toBeNull();
    expect(buildWaitlistQuery({})).toBeNull();
    expect(buildWaitlistQuery({ collection: 'not a fn' })).toBeNull();
  });

  it('flag OFF (default) → query legacy sin where', () => {
    const { fbDb, calls } = makeFakeFbDb();
    const q = buildWaitlistQuery(fbDb);
    expect(q).toBeDefined();
    expect(calls.map((c) => c.type)).toEqual(['collection', 'orderBy']);
    expect(calls[0]).toEqual({ type: 'collection', path: 'revision_waitlist' });
    expect(calls[1]).toEqual({ type: 'orderBy', field: 'createdAt', dir: 'asc' });
  });

  it('useServerFilter=false explicito → query legacy', () => {
    const { fbDb, calls } = makeFakeFbDb();
    buildWaitlistQuery(fbDb, { useServerFilter: false });
    expect(calls.map((c) => c.type)).toEqual(['collection', 'orderBy']);
  });

  it('useServerFilter=true → query con where(closedAt,==,null) + orderBy', () => {
    const { fbDb, calls } = makeFakeFbDb();
    buildWaitlistQuery(fbDb, { useServerFilter: true });
    expect(calls.map((c) => c.type)).toEqual(['collection', 'where', 'orderBy']);
    expect(calls[1]).toEqual({ type: 'where', field: 'closedAt', op: '==', value: null });
    expect(calls[2]).toEqual({ type: 'orderBy', field: 'createdAt', dir: 'asc' });
  });

  it('idempotencia: builds sucesivos no comparten estado', () => {
    const a = makeFakeFbDb();
    const b = makeFakeFbDb();
    buildWaitlistQuery(a.fbDb, { useServerFilter: true });
    buildWaitlistQuery(b.fbDb, { useServerFilter: false });
    // Cada fbDb tiene su propia cadena.
    expect(a.calls.map((c) => c.type)).toEqual(['collection', 'where', 'orderBy']);
    expect(b.calls.map((c) => c.type)).toEqual(['collection', 'orderBy']);
  });
});

describe('R10 §11 Opt 8 — applyClientFilter', () => {
  it('array vacio → array vacio', () => {
    expect(applyClientFilter([], shouldIncludeWaitlistDoc)).toEqual([]);
  });

  it('input no-array → array vacio (defensivo)', () => {
    // @ts-expect-error — intencional para test defensivo.
    expect(applyClientFilter(null, shouldIncludeWaitlistDoc)).toEqual([]);
    // @ts-expect-error
    expect(applyClientFilter(undefined, shouldIncludeWaitlistDoc)).toEqual([]);
  });

  it('includeFn no-funcion → devuelve copia sin filtrar', () => {
    const docs = [{ id: 'a', data: { stage: 'consumed' } }];
    // @ts-expect-error — intencional.
    const result = applyClientFilter(docs, null);
    expect(result).toEqual(docs);
    expect(result).not.toBe(docs); // es una copia
  });

  it('filtra docs consumed + closedAt — identico al pure filter', () => {
    const docs = [
      { id: 'a', data: { clientName: 'A' } },
      { id: 'b', data: { clientName: 'B', stage: 'consumed' } },
      { id: 'c', data: { clientName: 'C', closedAt: '2026-11-24T17:31:46Z' } },
      { id: 'd', data: { clientName: 'D' } },
    ];
    const kept = applyClientFilter(docs, shouldIncludeWaitlistDoc);
    expect(kept.map((d) => d.id)).toEqual(['a', 'd']);
  });
});

describe('R10 §11 Opt 8 — shadow comparison legacy vs server-filter', () => {
  // Modela el flow real:
  //   1. Firestore server devuelve docs segun la query (modelado por simulateServer).
  //   2. El callback cliente aplica shouldIncludeWaitlistDoc (defense-in-depth).
  // Queremos probar que con backfill completo (closedAt=null en todo abierto),
  // los dos modos devuelven el MISMO array final.

  /** Universo: 10 docs mixtos. 5 abiertos + 5 cerrados. */
  const universe = [
    { id: 'o1', data: { clientName: 'O1', stage: null, closedAt: null, createdAt: 1 } },
    { id: 'o2', data: { clientName: 'O2', closedAt: null, createdAt: 2 } }, // sin stage
    { id: 'o3', data: { clientName: 'O3', stage: 'pending', closedAt: null, createdAt: 3 } },
    { id: 'o4', data: { clientName: 'O4', stage: '', closedAt: null, createdAt: 4 } },
    { id: 'o5', data: { clientName: 'O5', stage: null, closedAt: null, createdAt: 5 } },
    {
      id: 'c1',
      data: { clientName: 'C1', stage: 'consumed', closedAt: '2026-11-01', createdAt: 6 },
    },
    { id: 'c2', data: { clientName: 'C2', closedAt: '2026-11-02', createdAt: 7 } }, // cleanup externo
    { id: 'c3', data: { clientName: 'C3', stage: 'consumed', closedAt: null, createdAt: 8 } }, // consumed sin closedAt
    { id: 'c4', data: { clientName: 'C4', closedAt: '2026-11-04', createdAt: 9 } },
    {
      id: 'c5',
      data: { clientName: 'C5', stage: 'consumed', closedAt: '2026-11-05', createdAt: 10 },
    },
  ];

  /** Simula lo que devuelve Firestore segun si hay where(closedAt,==,null). */
  function simulateServer(docs, useServerFilter) {
    if (useServerFilter) {
      // Solo docs con closedAt estrictamente igual a null.
      return docs.filter((d) => d.data.closedAt === null);
    }
    return docs.slice();
  }

  function pipeline(useServerFilter) {
    const serverDocs = simulateServer(universe, useServerFilter);
    return applyClientFilter(serverDocs, shouldIncludeWaitlistDoc).map((d) => d.id);
  }

  it('baseline: filter cliente-side correcto en modo legacy', () => {
    // Modo legacy baja todo (10) y descarta los 5 cerrados + 'c3' (consumed sin closedAt).
    // Quedan los 5 abiertos: o1..o5.
    expect(pipeline(false)).toEqual(['o1', 'o2', 'o3', 'o4', 'o5']);
  });

  it('server-filter con backfill parcial: NO coincide (c3 queda fuera) — lo esperado', () => {
    // Con backfill incompleto, docs consumed con closedAt=null sobreviven el
    // where pero el cliente igual los descarta por stage='consumed'. Esto es
    // DEFENSE-IN-DEPTH funcionando.
    expect(pipeline(true)).toEqual(['o1', 'o2', 'o3', 'o4', 'o5']);
    // Mismo resultado final que el legacy, aunque el server-filter haya
    // devuelto UN doc menos (c3 queda fuera del where pero tampoco pasaria
    // el filtro cliente). La paridad del output final se mantiene.
  });

  it('shadow paridad completa: mismo array final en ambos modos', () => {
    const legacy = pipeline(false);
    const serverFiltered = pipeline(true);
    expect(serverFiltered).toEqual(legacy);
  });

  it('backfill completo (closedAt explicito en todos): server-filter devuelve exactos 5 abiertos', () => {
    // Universo post-backfill: todo consumed/cerrado tiene closedAt!=null.
    const backfilled = universe.map((d) => {
      const { data } = d;
      if (data.stage === 'consumed' && data.closedAt === null) {
        return { ...d, data: { ...data, closedAt: '2026-11-30T00:00:00Z' } };
      }
      return d;
    });
    const serverDocs = backfilled.filter((d) => d.data.closedAt === null);
    expect(serverDocs.map((d) => d.id)).toEqual(['o1', 'o2', 'o3', 'o4', 'o5']);
    // Y el cliente-side filter no descarta ninguno (todos abiertos).
    const final = applyClientFilter(serverDocs, shouldIncludeWaitlistDoc).map((d) => d.id);
    expect(final).toEqual(['o1', 'o2', 'o3', 'o4', 'o5']);
  });

  it('docs legacy pre-v1027 (closedAt=undefined) — pre-backfill el server-filter los ESCONDE (bug critico si se activa sin backfill)', () => {
    // Firestore trata `undefined` como "campo ausente". where('closedAt','==',null)
    // NO matchea docs donde el campo no existe. Esto es la razon por la cual
    // el backfill es PRECONDICION obligatoria para activar el flag.
    // Modelamos ese escenario:
    const legacyDoc = {
      id: 'legacy1',
      data: { clientName: 'LEGACY', createdAt: 0 /* sin closedAt */ },
    };
    const withLegacy = [legacyDoc, ...universe];
    const serverDocs = withLegacy.filter((d) => d.data.closedAt === null);
    const ids = serverDocs.map((d) => d.id);
    // legacy1 NO aparece — este es el bug que el backfill previene.
    expect(ids).not.toContain('legacy1');
    // En modo legacy (sin where), si aparece:
    const legacyMode = applyClientFilter(withLegacy, shouldIncludeWaitlistDoc).map((d) => d.id);
    expect(legacyMode).toContain('legacy1');
    // Por eso: NO activar flag sin backfill ejecutado + verificado.
  });
});

describe('R10 §11 Opt 8 — integracion feature flag + builder (mini listener)', () => {
  /**
   * Mini simulacion del flow del listener en index.html:
   *   refBuilder = () => {
   *     const useServer = isWaitlistClosedFilterEnabled(phase0);
   *     return buildWaitlistQuery(fbDb, { useServerFilter: useServer });
   *   }
   */
  function miniRefBuilder(fbDb, phase0) {
    const useServerFilter = isWaitlistClosedFilterEnabled(phase0);
    return buildWaitlistQuery(fbDb, { useServerFilter });
  }

  it('phase0 sin flags → builder construye query legacy', () => {
    const { fbDb, calls } = makeFakeFbDb();
    miniRefBuilder(fbDb, { pure: {} });
    expect(calls.map((c) => c.type)).toEqual(['collection', 'orderBy']);
  });

  it('phase0 con flag=true → builder construye query con where', () => {
    const { fbDb, calls } = makeFakeFbDb();
    miniRefBuilder(fbDb, { featureFlags: { waitlist_closed_filter: true } });
    expect(calls.map((c) => c.type)).toEqual(['collection', 'where', 'orderBy']);
  });

  it('phase0 con flag=false explicito → builder construye query legacy', () => {
    const { fbDb, calls } = makeFakeFbDb();
    miniRefBuilder(fbDb, { featureFlags: { waitlist_closed_filter: false } });
    expect(calls.map((c) => c.type)).toEqual(['collection', 'orderBy']);
  });
});
