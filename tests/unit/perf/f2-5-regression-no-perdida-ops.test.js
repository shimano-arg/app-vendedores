// @ts-check
/**
 * F2.5 — Regresión: el debounce NO debe perder operaciones críticas.
 *
 * Contexto: v1590 debouncea 2 handlers adicionales:
 *   - onPcpSearchInput: solo filtra una lista en memoria + renderiza DOM.
 *     NO toca Firestore, NO llama callables, NO toca carrito/pedido/stock.
 *     → debounce 200ms trailing es seguro.
 *   - revalidateReviewSilently: solo lee DOM y llama showReviewError('')
 *     si todo está OK. NO escribe Firestore, NO llama callables.
 *     → debounce 150ms trailing es seguro.
 *
 * Este test verifica que ningún handler nuevo debounced toca por error
 * las collections Firestore sensibles (waitlist, pedidos, asig_refs,
 * revision_waitlist, reparto_items, backorders) ni callables.
 *
 * Es un snapshot-test estático: grep del cuerpo de las funciones
 * involucradas + verificación de que NO hay side effects remotos.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const INDEX_HTML = readFileSync('index.html', 'utf8');
const PEDIDOS_MODAL = readFileSync('src/domains/pedidos-modal.js', 'utf8');

function sliceFunction(source, header, maxLen = 4000) {
  const idx = source.indexOf(header);
  if (idx === -1) return '';
  // Buscar la siguiente DECLARACIÓN a top-level como corte. Tiene que
  // empezar al margen izquierdo (no indentado) para evitar matches dentro
  // del body. Usamos regex sobre el tail con lastIndex > 100 (skip header).
  const tail = source.slice(idx);
  const endPatterns = [/\nfunction\s+[a-zA-Z_$]/g, /\nwindow\.[a-zA-Z_$][a-zA-Z0-9_$]*\s*=/g];
  let endRel = Infinity;
  for (const re of endPatterns) {
    re.lastIndex = 100; // skip la cabecera
    const m = re.exec(tail);
    if (m && m.index < endRel) endRel = m.index;
  }
  if (!Number.isFinite(endRel)) endRel = maxLen;
  return tail.slice(0, Math.min(endRel, maxLen));
}

describe('F2.5 regression — _renderPcpList sigue siendo read-only sobre POINTS/approvedAltasList', () => {
  const body = sliceFunction(INDEX_HTML, 'function _renderPcpList(query){');

  it('tiene cuerpo capturable', () => {
    expect(body.length).toBeGreaterThan(200);
  });

  it('NO escribe a Firestore (no .set/.update/.add/.delete)', () => {
    // Patrones del SDK compat Firestore v9+.
    expect(body).not.toMatch(/\.doc\([^)]*\)\.set\(/);
    expect(body).not.toMatch(/\.doc\([^)]*\)\.update\(/);
    expect(body).not.toMatch(/\.collection\([^)]*\)\.add\(/);
    expect(body).not.toMatch(/\.doc\([^)]*\)\.delete\(/);
    expect(body).not.toMatch(/\.commit\(\)/);
    expect(body).not.toMatch(/batch\.set\(/);
    expect(body).not.toMatch(/batch\.update\(/);
  });

  it('NO llama a callables / httpsCallable', () => {
    expect(body).not.toMatch(/httpsCallable/);
    expect(body).not.toMatch(/\.call\(\{.*collectionId/);
  });

  it('NO toca waitlist/pedidos/asig_refs/revision_waitlist/reparto/backorders', () => {
    const SENSITIVE = [
      'waitlist',
      'pedidos',
      'asig_refs',
      'revision_waitlist',
      'reparto_items',
      'backorders',
      'client_master',
      'operations_log',
    ];
    for (const col of SENSITIVE) {
      // `collection("X")` o `doc(.../X/...)` indica mutación o lectura real.
      // _renderPcpList solo filtra arrays en memoria (POINTS/approvedAltasList).
      expect(body).not.toMatch(new RegExp('collection\\([\'"]' + col + '[\'"]'));
    }
  });

  it('solo hace filter + slice + map + innerHTML (DOM-only)', () => {
    expect(body).toMatch(/\.filter\(/);
    expect(body).toMatch(/\.slice\(0,\s*200\)/);
    expect(body).toMatch(/\.map\(/);
    expect(body).toMatch(/innerHTML/);
  });
});

describe('F2.5 regression — revalidateReviewSilently sigue siendo read-only sobre DOM', () => {
  const body = sliceFunction(PEDIDOS_MODAL, 'window.revalidateReviewSilently = function');

  it('tiene cuerpo capturable', () => {
    expect(body.length).toBeGreaterThan(200);
  });

  it('NO escribe a Firestore (no .set/.update/.add/.delete)', () => {
    expect(body).not.toMatch(/\.doc\([^)]*\)\.set\(/);
    expect(body).not.toMatch(/\.doc\([^)]*\)\.update\(/);
    expect(body).not.toMatch(/\.collection\([^)]*\)\.add\(/);
    expect(body).not.toMatch(/\.doc\([^)]*\)\.delete\(/);
    expect(body).not.toMatch(/\.commit\(\)/);
  });

  it('NO llama a callables / httpsCallable', () => {
    expect(body).not.toMatch(/httpsCallable/);
  });

  it('solo hace lecturas DOM via document.getElementById + showReviewError(empty)', () => {
    // Pattern: const fp = ((document.getElementById(...) || {}).value || '').trim()
    expect(body).toMatch(/document\.getElementById/);
    // Solo limpia el banner (string vacío). Nunca mete error nuevo.
    expect(body).toMatch(/showReviewError\(''\)/);
    // Y NO llama a showReviewError con mensaje no-vacío.
    expect(body).not.toMatch(/showReviewError\(['"][^'"]+['"]\)/);
  });

  it('early-return si faltan campos (no muta DOM visible salvo banner clear)', () => {
    // La función debe tener early returns tipo `if (!fpVal) return;`
    expect(body).toMatch(/return;/);
  });
});

describe('F2.5 regression — 20 keystrokes rápidos → estado final consistente', () => {
  // Simula el escenario: usuario tipea 20 caracteres rápido en el input
  // del picker. Con debounce trailing, solo la ÚLTIMA entrada se procesa.
  // El estado final (la lista renderizada) debe coincidir con tipear
  // directamente la última entrada completa.
  function makePerfDebounce() {
    return function _perfDebounce(fn, ms) {
      if (typeof fn !== 'function') return fn;
      let _t = null;
      return (...args) => {
        if (_t) clearTimeout(_t);
        _t = setTimeout(() => {
          _t = null;
          try {
            fn(...args);
          } catch (_e) {}
        }, ms);
      };
    };
  }

  it('onPcpSearchInput: 20 keystrokes → render recibe solo el query final', async () => {
    vi.useFakeTimers();
    const render = vi.fn();
    const onPcpSearchInput = function (ev) {
      const v = ev && ev.target && typeof ev.target.value === 'string' ? ev.target.value : '';
      render(v);
    };
    const debounced = makePerfDebounce()(onPcpSearchInput, 200);
    const QUERY_FINAL = 'REEL BAITCAST CURADO';
    // Simular tipear carácter por carácter.
    for (let i = 1; i <= QUERY_FINAL.length; i++) {
      debounced({ target: { value: QUERY_FINAL.slice(0, i) } });
      await vi.advanceTimersByTimeAsync(10); // 10ms entre keystrokes
    }
    // Aún no cumplió los 200ms de silencio → render NO llamado.
    expect(render).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(250);
    // Trailing se dispara UNA vez con el valor final.
    expect(render).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledWith(QUERY_FINAL);
    vi.useRealTimers();
  });

  it('revalidateReviewSilently: 20 keystrokes → banner-clear llamado 1 vez con estado final', async () => {
    vi.useFakeTimers();
    const showReviewError = vi.fn();
    // Simula los campos del DOM; en el último keystroke todos están OK.
    const state = { fp: '', fe: '', transpNombre: '', transpDir: '', clienteDir: '' };
    const revalidateReviewSilently = function () {
      if (!state.fp) return;
      if (!state.fe) return;
      if (state.fe === 'TRANSPORTISTA') {
        if (!state.transpNombre || !state.transpDir || !state.clienteDir) return;
      }
      showReviewError('');
    };
    const debounced = makePerfDebounce()(revalidateReviewSilently, 150);
    // Tipear progresivamente, cada keystroke intenta validar.
    state.fp = 'CONTADO';
    debounced();
    await vi.advanceTimersByTimeAsync(10);
    state.fe = 'TRANSPORTISTA';
    debounced();
    await vi.advanceTimersByTimeAsync(10);
    state.transpNombre = 'Cruz del Sur';
    debounced();
    await vi.advanceTimersByTimeAsync(10);
    state.transpDir = 'Av Corrientes 1234';
    debounced();
    await vi.advanceTimersByTimeAsync(10);
    state.clienteDir = 'Av Belgrano 4567';
    debounced();
    // Hasta acá ninguno de los calls intermedios fue "válido": tenían
    // early-return por campos faltantes. Con debounce solo corre el último.
    expect(showReviewError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    // Último call: todos los campos OK → banner-clear se dispara.
    expect(showReviewError).toHaveBeenCalledTimes(1);
    expect(showReviewError).toHaveBeenCalledWith('');
    vi.useRealTimers();
  });

  it('revalidateReviewSilently: 20 keystrokes SIN completar campos → banner NO se limpia (correcto)', async () => {
    vi.useFakeTimers();
    const showReviewError = vi.fn();
    // Simula los campos; forma_pago queda vacío → la función debe
    // early-returnar sin limpiar banner (banner stuck es SEGURO; banner
    // limpio incorrectamente sería el riesgo).
    const state = { fp: '', fe: '', transpNombre: '', transpDir: '', clienteDir: '' };
    const revalidateReviewSilently = function () {
      if (!state.fp) return;
      if (!state.fe) return;
      if (state.fe === 'TRANSPORTISTA') {
        if (!state.transpNombre || !state.transpDir || !state.clienteDir) return;
      }
      showReviewError('');
    };
    const debounced = makePerfDebounce()(revalidateReviewSilently, 150);
    for (let i = 0; i < 20; i++) {
      debounced();
      await vi.advanceTimersByTimeAsync(10);
    }
    await vi.advanceTimersByTimeAsync(200);
    // Nunca llamó showReviewError porque los campos nunca estuvieron OK.
    expect(showReviewError).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('F2.5 regression — side effects críticos NO quedan atrapados por debounce', () => {
  // Confirma que los handlers que SÍ hacen operaciones críticas NO están
  // en _targets del _installPerfDebounce (regresión: si alguien agregase
  // por error un handler con side effect Firestore al batch, lo pescamos).
  const idx = INDEX_HTML.indexOf('_installPerfDebounce');
  const sliceEnd = INDEX_HTML.indexOf('})();', idx);
  const block = INDEX_HTML.slice(idx, sliceEnd);

  const FORBIDDEN_IN_DEBOUNCE = [
    'commitPedido', // write pedidos + asig_refs
    'doConfirmPedido', // write pedido confirmed
    'absorbBoOnConfirm', // write pedido + BO absorbs
    'releaseAsigRef', // write asig_refs delete
    'createWaitlist', // write waitlist
    'addWaitlistItem', // write waitlist line
    'commitReparto', // write reparto_items
    'generarBackorder', // write backorders
  ];

  it.each(FORBIDDEN_IN_DEBOUNCE)('handler %s NO está en _targets (side effect crítico)', (fn) => {
    expect(block).not.toContain("'" + fn + "'");
  });
});
