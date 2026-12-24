// @ts-check
/**
 * F2.5 — Closure cobertura full buscadores (v1590).
 *
 * Reporte vigencia: C:\Users\shimano.sandbox\Desktop\RESPUESTAS\MODERNIZACION_MASTER\F2_5_PERF_LENTITUD_VIGENCIA.md
 *
 * El batch v1581 cubrió 21 de 30 buscadores. Quedaban 9 ocurrencias de 2
 * handlers sin debounce:
 *   - _renderPcpList (1 input #pcp-search, inline this.value → no wrapeable
 *     por _installPerfDebounce porque no es nombre de función en window)
 *   - revalidateReviewSilently (8 inputs oninput del modal review; no
 *     estaba en _targets)
 *
 * Este test cubre:
 *   1. window.onPcpSearchInput creado como wrapper del _renderPcpList.
 *   2. El input #pcp-search apunta a onPcpSearchInput(event), no al inline.
 *   3. _targets del _installPerfDebounce incluye onPcpSearchInput + revalidateReviewSilently.
 *   4. Semántica del debounce: trailing (último call gana).
 *   5. Semántica del wrapper onPcpSearchInput: null-safe sobre ev/target/value.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const INDEX_HTML = readFileSync('index.html', 'utf8');

describe('F2.5 §3.1 — _renderPcpList debounced via onPcpSearchInput wrapper', () => {
  it('window.onPcpSearchInput está definido como wrapper que lee ev.target.value', () => {
    // Buscar la DEFINICIÓN real (no la mención en el comment de rollback).
    const idx = INDEX_HTML.indexOf('window.onPcpSearchInput = function');
    expect(idx).toBeGreaterThan(-1);
    const slice = INDEX_HTML.slice(idx, idx + 400);
    // Lee ev.target.value de forma null-safe
    expect(slice).toMatch(
      /ev\s*&&\s*ev\.target\s*&&\s*typeof\s+ev\.target\.value\s*===\s*'string'/
    );
    // Invoca _renderPcpList con el valor extraído
    expect(slice).toMatch(/_renderPcpList\(v\)/);
  });

  it('el input #pcp-search apunta a onPcpSearchInput(event), NO al inline viejo', () => {
    // El input debe usar el wrapper (wrapeable por debounce).
    expect(INDEX_HTML).toMatch(
      /<input[^>]*id="pcp-search"[^>]*oninput="onPcpSearchInput\(event\)"/
    );
    // Y NO debe quedar el inline viejo COMO atributo real: verificamos que
    // no exista como `oninput=...` dentro de un tag <input ...>. El mismo
    // literal puede aparecer en comments de rollback (válido documentar),
    // así que miramos solo dentro de <input ...> con regex más estricta.
    expect(INDEX_HTML).not.toMatch(
      /<input[^>]*id="pcp-search"[^>]*oninput="_renderPcpList\(this\.value\)"/
    );
  });

  it('onPcpSearchInput está registrado en _targets del _installPerfDebounce con 200ms', () => {
    // La IIFE real está declarada con `(function _installPerfDebounce()`.
    // Hay menciones del nombre en comments de rollback más arriba del file,
    // así que buscamos el patrón IIFE puntual.
    const idx = INDEX_HTML.indexOf('(function _installPerfDebounce()');
    expect(idx).toBeGreaterThan(-1);
    const slice = INDEX_HTML.slice(idx, idx + 5000);
    expect(slice).toMatch(/\['onPcpSearchInput',\s*200\]/);
  });

  it('_renderPcpList se mantiene intacto (semántica preservada; sólo se envuelve el entry point)', () => {
    // La función sigue existiendo y acepta (query) como antes.
    expect(INDEX_HTML).toMatch(/function\s+_renderPcpList\s*\(query\)/);
  });
});

describe('F2.5 §3.1 — revalidateReviewSilently debounced globally', () => {
  it('revalidateReviewSilently está registrado en _targets con 150ms (validación en vivo)', () => {
    // La IIFE real está declarada con `(function _installPerfDebounce()`.
    // Hay menciones del nombre en comments de rollback más arriba del file,
    // así que buscamos el patrón IIFE puntual.
    const idx = INDEX_HTML.indexOf('(function _installPerfDebounce()');
    const slice = INDEX_HTML.slice(idx, idx + 5000);
    expect(slice).toMatch(/\['revalidateReviewSilently',\s*150\]/);
  });

  it('los 8 inputs oninput del modal review siguen apuntando a revalidateReviewSilently()', () => {
    // El wrapper debounced reemplaza window.revalidateReviewSilently en el
    // IIFE. Los inline handlers se resuelven en runtime → heredan el wrapper.
    // Los 8 inputs no cambian su atributo; sólo el binding global cambia.
    const INPUTS_REVIEW_IDS = [
      'rv-transp-nombre',
      'rv-transp-direccion',
      'rv-cliente-direccion',
      'rv-sucursal-direccion',
      'rv-retiro-nombre',
      'rv-retiro-apellido',
      'rv-retiro-dni',
      'rv-retiro-patente',
    ];
    for (const id of INPUTS_REVIEW_IDS) {
      const re = new RegExp(
        'id="' + id + '"[^>]*oninput="try\\{revalidateReviewSilently\\(\\)\\}catch\\(e\\)\\{\\}"'
      );
      expect(INDEX_HTML).toMatch(re);
    }
  });
});

describe('F2.5 — _targets cuenta esperada post-closure', () => {
  it('_targets contiene al menos 23 entradas (21 del batch v1581 + 2 del closure v1590)', () => {
    const idx = INDEX_HTML.indexOf('var _targets = [');
    expect(idx).toBeGreaterThan(-1);
    const sliceEnd = INDEX_HTML.indexOf('];', idx);
    const block = INDEX_HTML.slice(idx, sliceEnd);
    // Cada entrada del array es [fnName, ms]. Contar '[ ... , 150]' o
    // '[ ... , 200]' como approx. Usamos matches literales de pares.
    const entries = block.match(/\[\s*'[^']+'\s*,\s*\d+\s*\]/g) || [];
    expect(entries.length).toBeGreaterThanOrEqual(23);
  });
});

describe('F2.5 — contrato runtime de _perfDebounce (trailing, no pérdida del último call)', () => {
  // Reproduce la implementación de window._perfDebounce desde index.html y
  // verifica el contrato de comportamiento sin depender de montar el DOM.
  function makePerfDebounce() {
    // Pattern canónico copiado del index.html:6376.
    return function _perfDebounce(fn, ms) {
      if (typeof fn !== 'function') return fn;
      let _t = null;
      return (...args) => {
        if (_t) clearTimeout(_t);
        _t = setTimeout(() => {
          _t = null;
          try {
            fn(...args);
          } catch (_e) {
            // swallow; el wrapper no debe propagar.
          }
        }, ms);
      };
    };
  }

  it('20 llamadas rápidas → el handler se ejecuta UNA sola vez (trailing)', async () => {
    vi.useFakeTimers();
    const handler = vi.fn();
    const debounced = makePerfDebounce()(handler, 200);
    for (let i = 0; i < 20; i++) {
      debounced('call-' + i);
    }
    expect(handler).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(250);
    expect(handler).toHaveBeenCalledTimes(1);
    // El último argumento es el que gana (último call retenido).
    expect(handler).toHaveBeenCalledWith('call-19');
    vi.useRealTimers();
  });

  it('call → wait → call → wait: 2 ejecuciones separadas (no colapsa)', async () => {
    vi.useFakeTimers();
    const handler = vi.fn();
    const debounced = makePerfDebounce()(handler, 200);
    debounced('a');
    await vi.advanceTimersByTimeAsync(250);
    expect(handler).toHaveBeenCalledTimes(1);
    debounced('b');
    await vi.advanceTimersByTimeAsync(250);
    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenNthCalledWith(1, 'a');
    expect(handler).toHaveBeenNthCalledWith(2, 'b');
    vi.useRealTimers();
  });

  it('un handler que throwea no rompe el ciclo: el wrapper swallowea el error', async () => {
    vi.useFakeTimers();
    const handler = vi.fn(() => {
      throw new Error('boom');
    });
    const debounced = makePerfDebounce()(handler, 200);
    debounced();
    // No debe propagar el throw.
    await expect(vi.advanceTimersByTimeAsync(250)).resolves.not.toThrow();
    expect(handler).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe('F2.5 — wrapper onPcpSearchInput: null-safety contract', () => {
  // Reproduce el wrapper tal como vive en index.html.
  function makeOnPcpSearchInput(renderMock) {
    return function (ev) {
      const v = ev && ev.target && typeof ev.target.value === 'string' ? ev.target.value : '';
      renderMock(v);
    };
  }

  it('recibe event normal: pasa ev.target.value al render', () => {
    const render = vi.fn();
    const handler = makeOnPcpSearchInput(render);
    handler({ target: { value: 'REEL BAITCAST' } });
    expect(render).toHaveBeenCalledWith('REEL BAITCAST');
  });

  it('ev undefined: pasa cadena vacía al render (no throw)', () => {
    const render = vi.fn();
    const handler = makeOnPcpSearchInput(render);
    handler(undefined);
    expect(render).toHaveBeenCalledWith('');
  });

  it('ev sin target: pasa cadena vacía (no throw)', () => {
    const render = vi.fn();
    const handler = makeOnPcpSearchInput(render);
    handler({});
    expect(render).toHaveBeenCalledWith('');
  });

  it('ev.target.value no-string: coerce a cadena vacía (no throw)', () => {
    const render = vi.fn();
    const handler = makeOnPcpSearchInput(render);
    handler({ target: { value: 42 } });
    expect(render).toHaveBeenCalledWith('');
  });
});
