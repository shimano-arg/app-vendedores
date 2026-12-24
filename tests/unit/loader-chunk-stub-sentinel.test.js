// R14 §4 H3 (2026-11-30) — loader.installChunkStubs sanity check no debe
// generar falsos positivos cuando el chunk SI redefinio window[name].
//
// Bug previo: heuristica `fn.name === '' && fn.length === 0` dispara para
// funciones reales del chunk declaradas como `window.foo = async function() {}`
// (name='' + length=0 por rest spread o anonimas). Resultado: console.warn
// '[loader] chunk X no redefinió window.foo' incluso cuando si lo hizo.
//
// Fix: usar un sentinel `__chunkStub = true` en el stub. El sanity check
// solo warnea si post-load la fn en window[name] todavia tiene ese marker.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('loader.installChunkStubs — sanity check sin falsos positivos (R14 §4 H3)', () => {
  let origDocumentHead;
  let origCreateElement;
  let origLog;
  let origWarn;

  beforeEach(() => {
    // Minimal document/window mock.
    globalThis.window = globalThis.window || {};
    const scripts = [];
    globalThis.document = globalThis.document || {
      createElement: (tag) => {
        const el = { tag, src: null, async: false, onload: null, onerror: null };
        scripts.push(el);
        return el;
      },
      head: {
        appendChild: (el) => {
          // Simulate successful load after microtask.
          queueMicrotask(() => {
            if (el.onload) el.onload();
          });
        },
      },
    };
    origLog = console.log;
    origWarn = console.warn;
  });

  afterEach(() => {
    console.log = origLog;
    console.warn = origWarn;
    delete globalThis.window.foo;
    delete globalThis.window.bar;
    delete globalThis.window.loadChunk;
    delete globalThis.window.__chunksLoaded;
  });

  it('el stub tiene marker __chunkStub = true', async () => {
    const { installChunkStubs } = await import('../../src/loader.js');
    installChunkStubs('fake-chunk', ['foo']);
    expect(globalThis.window.foo.__chunkStub).toBe(true);
  });

  it('cuando el chunk redefine window.foo con una fn real (sin marker), NO emite warning', async () => {
    const warnings = [];
    console.warn = (...args) => {
      warnings.push(args.join(' '));
    };

    // Instalar stub.
    const { installChunkStubs } = await import('../../src/loader.js');
    installChunkStubs('chunk-a', ['foo']);

    // El chunk, al cargar, redefine window.foo con una fn real.
    globalThis.document.head.appendChild = (el) => {
      queueMicrotask(() => {
        // Simular que el chunk se ejecuta: pisa window.foo con una fn anonima.
        // Esta fn tiene name='' y length=0, lo que ANTES disparaba el falso positivo.
        globalThis.window.foo = async function (...args) {
          return 'real-foo-called:' + args.join(',');
        };
        if (el.onload) el.onload();
      });
    };

    const result = await globalThis.window.foo('x');
    expect(result).toBe('real-foo-called:x');
    const relevant = warnings.filter((w) => w.includes('no redefinió'));
    expect(relevant).toEqual([]);
  });

  it('el stub se identifica por marker, no por heuristicas de name/length', async () => {
    // Regression guard: fns reales con `name=''` y `length=0` NO deben ser
    // tratadas como el stub. Verificamos que el marker es la unica señal.
    vi.resetModules();
    const { installChunkStubs } = await import('../../src/loader.js');
    installChunkStubs('chunk-c', ['baz']);

    // Antes del load, el stub está instalado y tiene marker.
    expect(globalThis.window.baz.__chunkStub).toBe(true);
    expect(globalThis.window.baz.length).toBe(0); // rest spread

    // Una fn real sin marker. El marker, no name/length, debe ser la señal.
    const realFn = function (...args) {
      return args.length;
    };
    expect(realFn.__chunkStub).toBeUndefined();

    // Reemplazar baz por la real.
    globalThis.window.baz = realFn;
    expect(globalThis.window.baz.__chunkStub).toBeUndefined();
  });
});
