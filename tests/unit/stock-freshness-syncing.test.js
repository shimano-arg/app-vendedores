/**
 * stock-freshness-syncing.test.js — cobertura R11 §6 PERF-BOOT-01.
 *
 * Verifica el estado SYNCING agregado a stock-freshness:
 *   - buildSyncingFreshness() devuelve el estado de arranque.
 *   - isSyncing() lo identifica correctamente.
 *   - describeFreshness() lo diferencia de UNAVAILABLE con un badge propio.
 *   - shouldApplyStockUpdate() acepta el primer incoming correctamente.
 *   - Transiciones esperadas: SYNCING → FRESH / STALE_KNOWN / UNAVAILABLE.
 *
 * Fix del reporte: antes de este estado, en el primer boot con stock.json
 * stale del repo, el badge mostraba "Sync stock: hace 2 h" como si fuera el
 * dato actual. Ahora arranca como "Sincronizando…" hasta que llega el primer
 * server snapshot.
 */
import { describe, expect, it } from 'vitest';
import {
  buildFreshness,
  buildSyncingFreshness,
  describeFreshness,
  isSyncing,
  shouldApplyStockUpdate,
} from '../../src/pure/stock-freshness.js';

const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);

describe('buildSyncingFreshness — estado de arranque', () => {
  it('devuelve status=SYNCING, source=unknown, updatedAt=null', () => {
    const f = buildSyncingFreshness();
    expect(f.status).toBe('SYNCING');
    expect(f.source).toBe('unknown');
    expect(f.updatedAt).toBeNull();
  });

  it('es un objeto nuevo en cada llamada (sin mutación compartida)', () => {
    const a = buildSyncingFreshness();
    const b = buildSyncingFreshness();
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});

describe('isSyncing — identificación del estado', () => {
  it('true solo cuando status === SYNCING', () => {
    expect(isSyncing(buildSyncingFreshness())).toBe(true);
    expect(isSyncing({ source: 'firestore', updatedAt: T0, status: 'FRESH' })).toBe(false);
    expect(isSyncing(null)).toBe(false);
    expect(isSyncing(undefined)).toBe(false);
    expect(isSyncing({ status: 'UNAVAILABLE' })).toBe(false);
  });
});

describe('describeFreshness — SYNCING se diferencia de UNAVAILABLE', () => {
  it('SYNCING muestra "Sincronizando…" (no mezcla con "Sin fuente")', () => {
    const d = describeFreshness(buildSyncingFreshness(), T0);
    expect(d.label).toBe('Sincronizando…');
    // CSS debe ser sap-unknown (gris) para no sugerir error.
    expect(d.css).toBe('sap-unknown');
    // No debe mencionar edad en el tooltip — aún no hay dato.
    expect(d.title).not.toMatch(/hace\s+\d/);
  });

  it('UNAVAILABLE sigue siendo "Sin fuente de stock" (no se solapa)', () => {
    const d = describeFreshness({ source: 'unknown', updatedAt: null, status: 'UNAVAILABLE' }, T0);
    expect(d.label).toBe('Sin fuente de stock');
    expect(d.css).toBe('sap-unknown');
  });

  it('transición: SYNCING → FRESH al llegar primer server snapshot', () => {
    // Inicio.
    const bootstrap = buildSyncingFreshness();
    expect(describeFreshness(bootstrap, T0).label).toBe('Sincronizando…');
    // Llega snapshot server fresh.
    const fresh = buildFreshness('firestore', T0 - 60_000, T0);
    expect(describeFreshness(fresh, T0).label).toMatch(/Stock actualizado/);
  });

  it('transición: SYNCING → STALE_KNOWN si el único snapshot que llega es stock.json viejo', () => {
    const bootstrap = buildSyncingFreshness();
    expect(describeFreshness(bootstrap, T0).label).toBe('Sincronizando…');
    // Fallback: stock.json con 2h de edad.
    const stale = buildFreshness('stockJson', T0 - 2 * 60 * 60 * 1000, T0);
    const d = describeFreshness(stale, T0);
    expect(d.label).toMatch(/Ultimo stock conocido/);
    expect(d.css).toBe('sap-warn');
  });
});

describe('shouldApplyStockUpdate — SYNCING es equivalente a current vacío', () => {
  it('primer incoming aplica sobre SYNCING bootstrap', () => {
    const current = buildSyncingFreshness();
    const r = shouldApplyStockUpdate(current, { source: 'firestore', updatedAtMs: T0 });
    expect(r.apply).toBe(true);
    // Reason: como updatedAt es null, se considera current-empty.
    expect(r.reason).toBe('current-empty');
  });

  it('incoming sin timestamp sobre SYNCING: se acepta como first-load', () => {
    const current = buildSyncingFreshness();
    const r = shouldApplyStockUpdate(current, { source: 'stockJson', updatedAtMs: null });
    expect(r.apply).toBe(true);
    expect(r.reason).toBe('first-load-no-timestamp');
  });
});
