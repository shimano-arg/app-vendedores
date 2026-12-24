// @ts-nocheck
// E3 (e2b-perf): lazy chunk loader.
// El shell instala stubs proxy para los exports window.foo de cada chunk lazy.
// El primer llamado a window.foo dispara loadChunk(name), inyecta el <script>
// del chunk (que sobreescribe window.foo con la implementación real), y
// re-invoca window.foo con los args originales.
//
// Dedup: llamadas simultáneas a loadChunk('x') comparten la misma Promise.
//
// Uso desde shell:
//   installChunkStubs('visitas', ['openVisitaModal', 'closeVisitaModal', ...]);
//
// Uso desde inline / onclick HTML:
//   <button onclick="openVisitaModal()">  // funciona igual, el stub hace el lazy
//   await window.loadChunk('visitas'); window.openVisitaModal();  // pattern manual

const _loaded = Object.create(null); // {chunkName: true} — chunk ya inyectado
const _pending = Object.create(null); // {chunkName: Promise} — chunk en vuelo

/**
 * Carga el chunk `chunks/<name>.js` una sola vez. Idempotente + dedup.
 * @param {string} name
 * @returns {Promise<void>}
 */
export function loadChunk(name) {
  if (_loaded[name]) return Promise.resolve();
  if (_pending[name]) return _pending[name];
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = './chunks/' + name + '.js';
    s.async = false; // preservar orden de ejecución si se cargan varios en paralelo
    s.onload = () => {
      _loaded[name] = true;
      resolve();
    };
    s.onerror = () => {
      delete _pending[name];
      reject(new Error('loadChunk: failed to load chunks/' + name + '.js'));
    };
    document.head.appendChild(s);
  });
  _pending[name] = p;
  return p;
}

/**
 * Instala stubs `window.<funcName>` que hacen lazy loadChunk + re-invoke.
 * El chunk cuando carga sobreescribe `window.<funcName>` con la implementación real.
 *
 * Comportamiento del stub:
 *  - Retorna una Promise que resuelve al valor de retorno de la función real.
 *  - Los `onclick="foo()"` del HTML ignoran el retorno → funciona idéntico.
 *  - Callers programáticos que necesiten esperar deben `await` o `.then()`.
 *
 * @param {string} chunkName
 * @param {string[]} exportNames
 */
export function installChunkStubs(chunkName, exportNames) {
  for (const name of exportNames) {
    // No sobreescribir si el chunk ya está cargado (defensivo).
    if (_loaded[chunkName]) continue;
    // R14 §4 H3 (2026-11-30): sanity check sin falsos positivos.
    //
    // El check previo `fn === window[name] && fn.name === '' && fn.length === 0`
    // tenia dos problemas:
    //   1. `fn === window[name]` comparaba la misma ref — siempre `true`.
    //   2. `fn.name === '' && fn.length === 0` dispara tambien para las fns
    //      reales del chunk declaradas como `window.foo = async function() {…}`
    //      o `function(...rest) {…}` — todas rest-spread valen `length === 0`
    //      y las asignadas directo a `window.foo` tienen `name === ''`. Era un
    //      false positive sistematico contra chunks que SI se cargaron bien.
    //
    // Fix: marcar el stub con un sentinel `__chunkStub = true`. El sanity
    // check post-load solo warnea si la fn actual en `window[name]` es el
    // mismo stub (ie. el chunk realmente no redefinio). Esta señal positiva
    // es inambigua (no depende de heuristicas de nombre/length).
    // @ts-expect-error — window augmentation runtime-only
    const stub = function (...args) {
      return loadChunk(chunkName).then(() => {
        const fn = window[name];
        if (fn && fn.__chunkStub === true) {
          console.warn('[loader] chunk', chunkName, 'no redefinió window.' + name);
        }
        return fn.apply(this, args);
      });
    };
    // @ts-expect-error — custom marker for stub identity.
    stub.__chunkStub = true;
    // @ts-expect-error — window augmentation runtime-only
    window[name] = stub;
  }
}

// Expose to inline for manual usage.
if (typeof window !== 'undefined') {
  // @ts-expect-error
  window.loadChunk = loadChunk;
  // @ts-expect-error
  window.__chunksLoaded = _loaded;
}

// v679 (2026-08-26) PERF Fase 3: lazy loader para libs externas CDN
// (ExcelJS, JSZip, polygonClipping). Similar patron que loadChunk pero
// para <script src=cdn-url> con check de global existente.
//
// Uso:
//   await window.loadExternalLib(
//     'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js',
//     'ExcelJS'
//   );
//   const wb = new ExcelJS.Workbook();
//
// Idempotente + dedup: llamadas concurrentes comparten Promise.
const _extLoaded = Object.create(null); // {url: true}
const _extPending = Object.create(null); // {url: Promise}
export function loadExternalLib(url, globalName) {
  if (globalName && typeof window[globalName] !== 'undefined') return Promise.resolve();
  if (_extLoaded[url]) return Promise.resolve();
  if (_extPending[url]) return _extPending[url];
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.crossOrigin = 'anonymous';
    s.onload = () => {
      _extLoaded[url] = true;
      resolve();
    };
    s.onerror = () => {
      delete _extPending[url];
      reject(new Error('loadExternalLib: failed to load ' + url));
    };
    document.head.appendChild(s);
  });
  _extPending[url] = p;
  return p;
}

if (typeof window !== 'undefined') {
  // @ts-expect-error
  window.loadExternalLib = loadExternalLib;
  // Shorthand para las 3 libs mas usadas
  // @ts-expect-error
  window.loadExcelJS = () =>
    loadExternalLib('https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js', 'ExcelJS');
  // @ts-expect-error
  window.loadJSZip = () =>
    loadExternalLib('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js', 'JSZip');
  // @ts-expect-error
  window.loadPolygonClipping = () =>
    loadExternalLib(
      'https://cdn.jsdelivr.net/npm/polygon-clipping@0.15.3/dist/polygon-clipping.umd.min.js',
      'polygonClipping'
    );
}
