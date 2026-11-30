/**
 * stock-freshness.test.js — cobertura R8 §3.
 *
 * Verifica:
 * - classifyFreshness: límites FRESH/STALE_KNOWN/OUTDATED/UNAVAILABLE.
 * - shouldApplyStockUpdate: anti-regresión + prioridad de fuentes.
 * - buildFreshness: construcción consistente.
 * - describeFreshness: textos y clase CSS correcta por estado.
 * - toMsEpoch: parsing de Firestore Timestamp, Date, ISO string, seconds.
 */
import { describe, expect, it } from 'vitest';
import {
  buildFreshness,
  classifyFreshness,
  describeFreshness,
  FRESHNESS_THRESHOLDS,
  humanizeAge,
  SOURCE_PRIORITY,
  shouldApplyStockUpdate,
  toMsEpoch,
} from '../../src/pure/stock-freshness.js';

const T0 = Date.UTC(2026, 10, 30, 12, 0, 0); // 2026-11-30 12:00:00 UTC

describe('classifyFreshness — límites de cada estado', () => {
  it('UNAVAILABLE cuando updatedAt es null', () => {
    expect(classifyFreshness(null, T0)).toBe('UNAVAILABLE');
  });
  it('UNAVAILABLE cuando updatedAt no es finito', () => {
    expect(classifyFreshness(Number.NaN, T0)).toBe('UNAVAILABLE');
    expect(classifyFreshness(Number.POSITIVE_INFINITY, T0)).toBe('UNAVAILABLE');
  });
  it('FRESH cuando age < 10 min', () => {
    expect(classifyFreshness(T0 - 1000, T0)).toBe('FRESH'); // 1s
    expect(classifyFreshness(T0 - 9 * 60 * 1000, T0)).toBe('FRESH'); // 9min
  });
  it('STALE_KNOWN en frontera a 10 min exactos', () => {
    expect(classifyFreshness(T0 - FRESHNESS_THRESHOLDS.FRESH_MS, T0)).toBe('STALE_KNOWN');
  });
  it('STALE_KNOWN hasta antes de 1 día', () => {
    expect(classifyFreshness(T0 - 23 * 60 * 60 * 1000, T0)).toBe('STALE_KNOWN');
  });
  it('OUTDATED a partir de 1 día exacto', () => {
    expect(classifyFreshness(T0 - FRESHNESS_THRESHOLDS.STALE_KNOWN_MS, T0)).toBe('OUTDATED');
    expect(classifyFreshness(T0 - 2 * 24 * 60 * 60 * 1000, T0)).toBe('OUTDATED');
  });
  it('clock skew leve (<1 min en el futuro) se trata como FRESH', () => {
    expect(classifyFreshness(T0 + 30 * 1000, T0)).toBe('FRESH');
  });
  it('clock skew fuerte (>1 min en el futuro) se trata como UNAVAILABLE', () => {
    expect(classifyFreshness(T0 + 5 * 60 * 1000, T0)).toBe('UNAVAILABLE');
  });
});

describe('shouldApplyStockUpdate — anti-regresión', () => {
  it('primer load sin estado previo → aplicar', () => {
    const r = shouldApplyStockUpdate(null, { source: 'stockJson', updatedAtMs: T0 });
    expect(r.apply).toBe(true);
    expect(r.reason).toBe('current-empty');
  });
  it('current sin updatedAt → aplicar (upgrade)', () => {
    const current = { source: 'stockJson', updatedAt: null, status: 'UNAVAILABLE' };
    const r = shouldApplyStockUpdate(current, { source: 'firestore', updatedAtMs: T0 });
    expect(r.apply).toBe(true);
  });
  it('incoming más nuevo que current → aplicar', () => {
    const current = { source: 'stockJson', updatedAt: T0 - 60 * 60 * 1000, status: 'STALE_KNOWN' };
    const r = shouldApplyStockUpdate(current, { source: 'stockJson', updatedAtMs: T0 });
    expect(r.apply).toBe(true);
    expect(r.reason).toBe('incoming-newer');
  });
  it('incoming más viejo que current → RECHAZAR (caso crítico R8 §3)', () => {
    // Caso real: firestore acaba de actualizar a T0, luego setInterval dispara
    // loadStockSnapshot() que recibe un stock.json con updatedAt T0-20min.
    const current = { source: 'firestore', updatedAt: T0, status: 'FRESH' };
    const incoming = { source: 'stockJson', updatedAtMs: T0 - 20 * 60 * 1000 };
    const r = shouldApplyStockUpdate(current, incoming);
    expect(r.apply).toBe(false);
    expect(r.reason).toBe('incoming-older');
  });
  it('mismo timestamp, firestore pisa stockJson (prioridad)', () => {
    const current = { source: 'stockJson', updatedAt: T0, status: 'FRESH' };
    const incoming = { source: 'firestore', updatedAtMs: T0 };
    const r = shouldApplyStockUpdate(current, incoming);
    expect(r.apply).toBe(true);
    expect(r.reason).toBe('same-timestamp-same-or-higher-priority');
  });
  it('mismo timestamp, stockJson NO pisa firestore (regresión soft)', () => {
    const current = { source: 'firestore', updatedAt: T0, status: 'FRESH' };
    const incoming = { source: 'stockJson', updatedAtMs: T0 };
    const r = shouldApplyStockUpdate(current, incoming);
    expect(r.apply).toBe(false);
    expect(r.reason).toBe('same-timestamp-lower-priority');
  });
  it('mismo timestamp, syncSapStock pisa stockJson', () => {
    const current = { source: 'stockJson', updatedAt: T0, status: 'FRESH' };
    const incoming = { source: 'syncSapStock', updatedAtMs: T0 };
    const r = shouldApplyStockUpdate(current, incoming);
    expect(r.apply).toBe(true);
  });
  it('mismo timestamp, firestore pisa syncSapStock', () => {
    const current = { source: 'syncSapStock', updatedAt: T0, status: 'FRESH' };
    const incoming = { source: 'firestore', updatedAtMs: T0 };
    const r = shouldApplyStockUpdate(current, incoming);
    expect(r.apply).toBe(true);
  });
  it('incoming sin timestamp cuando current existe → RECHAZAR', () => {
    const current = { source: 'firestore', updatedAt: T0, status: 'FRESH' };
    const r = shouldApplyStockUpdate(current, { source: 'stockJson', updatedAtMs: null });
    expect(r.apply).toBe(false);
    expect(r.reason).toBe('incoming-no-timestamp-current-exists');
  });
  it('incoming inválido (no objeto) → RECHAZAR', () => {
    const r = shouldApplyStockUpdate(null, null);
    expect(r.apply).toBe(false);
    expect(r.reason).toBe('incoming-invalid');
  });
  it('paridad: dos fuentes misma data → mismo resultado consistente', () => {
    // Dos aplicaciones secuenciales (firestore + syncSapStock mismo timestamp)
    // deben dejar firestore como fuente activa (prioridad mayor).
    let state = null;
    const d1 = shouldApplyStockUpdate(state, { source: 'firestore', updatedAtMs: T0 });
    expect(d1.apply).toBe(true);
    state = { source: 'firestore', updatedAt: T0, status: 'FRESH' };
    const d2 = shouldApplyStockUpdate(state, { source: 'syncSapStock', updatedAtMs: T0 });
    // syncSapStock prio 2 vs firestore prio 3 — NO pisar.
    expect(d2.apply).toBe(false);
  });
});

describe('buildFreshness — construcción consistente', () => {
  it('con timestamp fresco', () => {
    const f = buildFreshness('firestore', T0 - 60 * 1000, T0);
    expect(f.source).toBe('firestore');
    expect(f.updatedAt).toBe(T0 - 60 * 1000);
    expect(f.status).toBe('FRESH');
  });
  it('con timestamp null → UNAVAILABLE', () => {
    const f = buildFreshness('firestore', null, T0);
    expect(f.status).toBe('UNAVAILABLE');
    expect(f.updatedAt).toBeNull();
  });
  it('source desconocida se normaliza a unknown', () => {
    const f = buildFreshness('invalid-source', T0, T0);
    expect(f.source).toBe('unknown');
  });
  it('todas las fuentes conocidas se preservan', () => {
    for (const src of ['firestore', 'syncSapStock', 'stockJson']) {
      const f = buildFreshness(src, T0, T0);
      expect(f.source).toBe(src);
    }
  });
});

describe('describeFreshness — UI badge por status', () => {
  it('FRESH → sap-ok con "Stock actualizado"', () => {
    const f = buildFreshness('firestore', T0 - 2 * 60 * 1000, T0);
    const d = describeFreshness(f, T0);
    expect(d.css).toBe('sap-ok');
    expect(d.label).toContain('Stock actualizado');
    expect(d.label).toContain('2 min');
  });
  it('STALE_KNOWN → sap-warn con "Ultimo stock conocido"', () => {
    const f = buildFreshness('stockJson', T0 - 25 * 60 * 1000, T0);
    const d = describeFreshness(f, T0);
    expect(d.css).toBe('sap-warn');
    expect(d.label).toContain('Ultimo stock conocido');
  });
  it('OUTDATED → sap-err con "Stock desactualizado"', () => {
    const f = buildFreshness('stockJson', T0 - 2 * 24 * 60 * 60 * 1000, T0);
    const d = describeFreshness(f, T0);
    expect(d.css).toBe('sap-err');
    expect(d.label).toContain('Stock desactualizado');
    expect(d.title).toContain('OUTDATED');
  });
  it('UNAVAILABLE → sap-unknown con "Sin fuente de stock"', () => {
    const f = buildFreshness('unknown', null, T0);
    const d = describeFreshness(f, T0);
    expect(d.css).toBe('sap-unknown');
    expect(d.label).toContain('Sin fuente');
  });
});

describe('transiciones de status en el tiempo', () => {
  // R8 §3 explícito: Test status transitions FRESH → STALE_KNOWN → OUTDATED
  it('un snapshot envejece FRESH → STALE_KNOWN → OUTDATED', () => {
    const t0 = T0;
    const f = buildFreshness('firestore', t0, t0);
    expect(f.status).toBe('FRESH');
    // 11 min después: STALE_KNOWN
    const f1 = buildFreshness('firestore', t0, t0 + 11 * 60 * 1000);
    expect(f1.status).toBe('STALE_KNOWN');
    // 25 h después: OUTDATED
    const f2 = buildFreshness('firestore', t0, t0 + 25 * 60 * 60 * 1000);
    expect(f2.status).toBe('OUTDATED');
  });
});

describe('toMsEpoch — parsing heterogéneo', () => {
  it('number (ms) pass-through', () => {
    expect(toMsEpoch(T0)).toBe(T0);
  });
  it('Date', () => {
    expect(toMsEpoch(new Date(T0))).toBe(T0);
  });
  it('ISO string', () => {
    expect(toMsEpoch(new Date(T0).toISOString())).toBe(T0);
  });
  it('Firestore Timestamp (toMillis)', () => {
    const fakeTs = { toMillis: () => T0 };
    expect(toMsEpoch(fakeTs)).toBe(T0);
  });
  it('Firestore Timestamp (toDate)', () => {
    const fakeTs = { toDate: () => new Date(T0) };
    expect(toMsEpoch(fakeTs)).toBe(T0);
  });
  it('Firestore Timestamp (seconds)', () => {
    const fakeTs = { seconds: Math.floor(T0 / 1000) };
    expect(toMsEpoch(fakeTs)).toBe(Math.floor(T0 / 1000) * 1000);
  });
  it('null / undefined → null', () => {
    expect(toMsEpoch(null)).toBeNull();
    expect(toMsEpoch(undefined)).toBeNull();
  });
  it('string inválido → null', () => {
    expect(toMsEpoch('not-a-date')).toBeNull();
  });
});

describe('SOURCE_PRIORITY shape', () => {
  it('firestore > syncSapStock > stockJson > unknown', () => {
    expect(SOURCE_PRIORITY.firestore).toBeGreaterThan(SOURCE_PRIORITY.syncSapStock);
    expect(SOURCE_PRIORITY.syncSapStock).toBeGreaterThan(SOURCE_PRIORITY.stockJson);
    expect(SOURCE_PRIORITY.stockJson).toBeGreaterThan(SOURCE_PRIORITY.unknown);
  });
});

describe('humanizeAge', () => {
  it('menos de 1 min → ahora', () => {
    expect(humanizeAge(5 * 1000)).toBe('ahora');
  });
  it('minutos', () => {
    expect(humanizeAge(5 * 60 * 1000)).toBe('hace 5 min');
  });
  it('horas', () => {
    expect(humanizeAge(3 * 60 * 60 * 1000)).toBe('hace 3 h');
  });
  it('días', () => {
    expect(humanizeAge(2 * 24 * 60 * 60 * 1000)).toBe('hace 2 d');
  });
  it('NaN y negativos → ahora (defensa)', () => {
    expect(humanizeAge(Number.NaN)).toBe('ahora');
    expect(humanizeAge(-1000)).toBe('ahora');
  });
});

describe('fallback: reconexión a Firestore tras caída', () => {
  // R8 §3 explícito: "Si Firestore listener falla por N segundos, mantener
  // fallback stock.json. Al reconectar: re-establecer listener y marcar fresh."
  it('escenario: firestore cae → stockJson toma relevo → firestore vuelve', () => {
    // t=0: firestore fresh.
    const state = buildFreshness('firestore', T0, T0);
    expect(state.status).toBe('FRESH');
    // t=15min: firestore sigue sin update. stockJson llega con dato más viejo (T0-30min).
    // No debe pisar (anti-regresión).
    const rejected = shouldApplyStockUpdate(state, {
      source: 'stockJson',
      updatedAtMs: T0 - 30 * 60 * 1000,
    });
    expect(rejected.apply).toBe(false);
    // Pero el status del current ahora es STALE_KNOWN (pasaron 15min sin update).
    const stateAt15 = buildFreshness(state.source, state.updatedAt, T0 + 15 * 60 * 1000);
    expect(stateAt15.status).toBe('STALE_KNOWN');
    // t=20min: firestore vuelve con dato más nuevo (T0+20min).
    const accepted = shouldApplyStockUpdate(stateAt15, {
      source: 'firestore',
      updatedAtMs: T0 + 20 * 60 * 1000,
    });
    expect(accepted.apply).toBe(true);
    const back = buildFreshness('firestore', T0 + 20 * 60 * 1000, T0 + 20 * 60 * 1000);
    expect(back.status).toBe('FRESH');
  });
});
