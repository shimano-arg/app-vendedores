// @ts-check
/**
 * Firestore Opt 1 (v1590 2026-11-30) — eliminar listener duplicado
 * `pedidos_own` para admin/gerente/viewer/interno.
 *
 * Contexto: el listener `pedidos_own` filtraba por `assignedVendorUid==uid`
 * solo para vendedor; para admin/gerente/viewer/interno hacía exactamente
 * la misma query (`fbDb.collection('pedidos')` sin where) que `pedidos_all`.
 * Duplicacion de reads 1:1 por cada write.
 *
 * Fix: skip del `ensureListenerWithFallback('pedidos_own', ...)` cuando
 * `userRole` está en el set {admin, gerente, viewer, interno}. Los dicts
 * `pending`/`confirmed` se derivan de `globalPedidos` via
 * `_rebuildPendingConfirmedFromGlobal()` dentro del callback de
 * `pedidos_all`.
 *
 * Reduccion esperada: 15-20% del total diario (~300k-500k reads/dia).
 * Evidencia: Desktop\RESPUESTAS\MODERNIZACION_MASTER\FIRESTORE_READS_DESGLOSE_Y_OPTIMIZACION.md §6.1 + §10.1.
 *
 * Validaciones (sin ejecutar listener en vivo — grep del inline):
 *   T1  guard `_opt1SkipPedidosOwn` existe y matchea los 4 roles.
 *   T2  el `ensureListenerWithFallback('pedidos_own', ...)` está envuelto por
 *       `if (!_opt1SkipPedidosOwn)` (short-circuit).
 *   T3  `pedidos_all` projection incluye `orderNumber` y `source`.
 *   T4  helper `_rebuildPendingConfirmedFromGlobal` existe + se llama en el
 *       callback de `pedidos_all` para roles admin/gerente/viewer/interno.
 *   T5  invariante: vendedor SIGUE usando `pedidos_own` + filter
 *       `assignedVendorUid`.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const INDEX_HTML = readFileSync('index.html', 'utf8');

describe('Firestore Opt 1 — skip listener pedidos_own para admin/gerente/viewer/interno', () => {
  it('T1 guard `_opt1SkipPedidosOwn` matchea los 4 roles redundantes', () => {
    const idx = INDEX_HTML.indexOf('const _opt1SkipPedidosOwn');
    expect(idx).toBeGreaterThan(0);
    const slice = INDEX_HTML.slice(idx, idx + 300);
    expect(slice).toMatch(/userRole === ['"]admin['"]/);
    expect(slice).toMatch(/userRole === ['"]gerente['"]/);
    expect(slice).toMatch(/userRole === ['"]viewer['"]/);
    expect(slice).toMatch(/userRole === ['"]interno['"]/);
  });

  it('T2 ensureListenerWithFallback(pedidos_own) esta envuelto por `if (!_opt1SkipPedidosOwn)`', () => {
    const idx = INDEX_HTML.indexOf("ensureListenerWithFallback(\n    'pedidos_own'");
    expect(idx).toBeGreaterThan(0);
    // Buscar en los 200 chars PREVIOS al ensureListenerWithFallback el guard
    // y a los 50 posteriores (para capturar el `ensureListenerWithFallback`
    // despues del `if (...)`).
    const slice = INDEX_HTML.slice(Math.max(0, idx - 200), idx + 60);
    expect(slice).toMatch(/if\s*\(\s*!_opt1SkipPedidosOwn\s*\)\s*ensureListenerWithFallback/);
  });

  it('T3 pedidos_all projection incluye orderNumber + source', () => {
    const idx = INDEX_HTML.indexOf("ensureListenerWithFallback(\n    'pedidos_all'");
    expect(idx).toBeGreaterThan(0);
    const slice = INDEX_HTML.slice(idx, idx + 4000);
    // orderNumber y source existian solo en `pedidos_own`. Post Opt 1 deben
    // estar tambien en `pedidos_all` para que globalPedidos los exponga a
    // los consumidores del listener_pedidos_all (renderConfirmadosList etc).
    expect(slice).toMatch(/orderNumber:\s*d\.orderNumber\s*\|\|\s*null/);
    expect(slice).toMatch(/source:\s*d\.source\s*\|\|\s*null/);
  });

  it('T4 helper _rebuildPendingConfirmedFromGlobal existe y se llama en pedidos_all para los 4 roles', () => {
    // Helper existe.
    expect(INDEX_HTML).toMatch(/function\s+_rebuildPendingConfirmedFromGlobal\s*\(\s*\)/);
    // Se llama dentro del callback de pedidos_all para los 4 roles redundantes.
    const idx = INDEX_HTML.indexOf("ensureListenerWithFallback(\n    'pedidos_all'");
    const slice = INDEX_HTML.slice(idx, idx + 8000);
    // Buscar la expresion de llamada (no la mencion en comment). Match sin
    // prefijo `_global` para evitar la referencia en comments.
    expect(slice).toMatch(/\s_rebuildPendingConfirmedFromGlobal\(\);/);
    // Guard de los 4 roles alrededor del call. Usamos indexOf del call real
    // (con `();`) para no encontrar las menciones del comment.
    const callIdx = slice.indexOf('_rebuildPendingConfirmedFromGlobal();');
    expect(callIdx).toBeGreaterThan(0);
    const roleGuardSlice = slice.slice(Math.max(0, callIdx - 400), callIdx);
    expect(roleGuardSlice).toMatch(/userRole === ['"]admin['"]/);
    expect(roleGuardSlice).toMatch(/userRole === ['"]gerente['"]/);
    expect(roleGuardSlice).toMatch(/userRole === ['"]viewer['"]/);
    expect(roleGuardSlice).toMatch(/userRole === ['"]interno['"]/);
  });

  it('T5 invariante: vendedor sigue usando pedidos_own con filter assignedVendorUid', () => {
    // El codigo interno del listener preserva la rama `assignedVendorUid`
    // para rol vendedor. Si futuro refactoriza y la elimina, este test lo
    // detecta como breaking.
    const idx = INDEX_HTML.indexOf("ensureListenerWithFallback(\n    'pedidos_own'");
    const slice = INDEX_HTML.slice(idx, idx + 800);
    expect(slice).toMatch(/where\(['"]assignedVendorUid['"],\s*['"]==['"],\s*currentUser\.uid\)/);
    // El guard `if (!_opt1SkipPedidosOwn)` garantiza que la rama vendedor
    // sigue ejecutando el ensureListenerWithFallback cuando userRole==='vendedor'
    // (no esta en el set skip).
    expect(INDEX_HTML).toMatch(
      /const\s+_opt1SkipPedidosOwn\s*=\s*\(userRole === ['"]admin['"][^;]+['"]interno['"]\)/
    );
  });
});

describe('Firestore Opt 1 — helper _rebuildPendingConfirmedFromGlobal shape', () => {
  it('T10 helper proyecta los mismos fields que el entry legacy de pedidos_own', () => {
    const fnMatch = INDEX_HTML.match(
      /function\s+_rebuildPendingConfirmedFromGlobal\s*\(\s*\)\s*\{[\s\S]*?\n\}\nwindow\._rebuildPendingConfirmedFromGlobal/
    );
    expect(fnMatch, 'helper _rebuildPendingConfirmedFromGlobal no encontrado').not.toBeNull();
    const fnBody = fnMatch ? fnMatch[0] : '';
    // Fields minimos que el UI de Pedidos/Confirmados consume:
    for (const field of [
      '_fsId',
      'month',
      'monthIdx',
      'year',
      'orderNumber',
      'source',
      'confirmedAt',
      'finalizedAt',
      'lines',
      'discountSnapshot',
      'subtotalArs',
      'netAmountArs',
      'discountPct',
      'condicionPago',
      'formaEntrega',
      'observaciones',
      'transferidoSAP',
      'sapDocTotal',
      'sapDocTotalSource',
      'transferError',
      'sapEstado',
      'sapEstadoDetalles',
      'sapEstadoUpdatedAt',
    ]) {
      expect(fnBody, `helper debe proyectar ${field}`).toContain(`${field}:`);
    }
    // Agrupamiento: stage === 'confirmed' → newConfirmed, else → newPending
    expect(fnBody).toMatch(/p\.stage === ['"]confirmed['"]/);
    // Idempotencia: debe terminar en renderPedidosTab + drawMarkers + sidebar.
    expect(fnBody).toContain('renderPedidosTab');
    expect(fnBody).toContain('drawMarkers');
    expect(fnBody).toContain('_updateSidebarLeftCards');
  });
});

describe('v1590 — bump version', () => {
  it('T40 APP_VERSION y CACHE_VERSION bumped a >= v1590', () => {
    const html = readFileSync('index.html', 'utf8');
    const sw = readFileSync('sw.js', 'utf8');
    const appMatch = html.match(/const APP_VERSION = 'v(\d+)'/);
    const swMatch = sw.match(/const CACHE_VERSION = 'v(\d+)'/);
    expect(appMatch).not.toBeNull();
    expect(swMatch).not.toBeNull();
    // @ts-expect-error — matched above
    expect(Number(appMatch[1])).toBeGreaterThanOrEqual(1590);
    // @ts-expect-error — matched above
    expect(appMatch[1]).toBe(swMatch[1]);
  });
});
