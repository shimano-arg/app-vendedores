// @ts-check
/**
 * stat-card-state.js — pure helpers para el estado visual de las stat-cards
 * del header (Localidades / Clientes en SAP / LEADS / Tiendas).
 *
 * Fix R11 §6 PERF-BOOT-01 (2026-11-30):
 * --------------------------------------
 * Síntoma reportado por Mariano: en el primer paint post-login, las 4 cards
 * muestran "0" durante segundos (a veces minutos cuando reCAPTCHA v3 throttlea
 * AppCheck 24h). El "0" se lee como "dato confirmado" aunque los datos aún
 * no hayan llegado del server. firestore-read-policy §102 fuerza source:
 * 'server' para `pedidos`, `revision_waitlist`, `app_config/stock_snapshot`,
 * `ingresos_reparto` → el primer render visible espera un server snapshot
 * y rechaza cualquier snapshot `fromCache` (correcto, previene bug URQUIOLA
 * v1498, pero sin UX transicional).
 *
 * Esta fix es PRESENTACIÓN-ONLY. No toca reglas de confirmación de pedidos,
 * no toca BR, no toca Reparto/ASIG/BO/pedidos/catálogo. Sólo diferencia
 * visualmente 4 estados:
 *
 *   LOADING  — "Cargando datos": aún no llegó el primer server snapshot.
 *              Visualmente: skeleton shimmer, label "—". El "0" NO se muestra.
 *   READY    — "Dato confirmado": llegó al menos un server snapshot y el
 *              valor fue computado. Visualmente: número real.
 *   EMPTY    — "Sin datos reales": server respondió y el resultado es 0.
 *              Visualmente: "0" + tooltip "Sin resultados para el filtro".
 *   ERROR    — "Error de conexión": onSnapshot disparó error o fetch falló.
 *              Visualmente: "—" + badge color rojo + tooltip "Reintentando…".
 *
 * Pure (sin side-effects): recibe { loaded, error, value } y devuelve el
 * estado. El wire al DOM lo hace `applyStatCardState(el, state, value, deps)`
 * que acepta un documentLike para tests sin jsdom.
 *
 * Restricciones R11 §6 (reportes diagnóstico):
 *   - No oculta problema mediante skeleton sin investigar causa (ya investigado:
 *     R11_PERF_BOOT_01_DIAGNOSTICO.md + R11_FRESCURA_STOCK_DIAGNOSTICO.md).
 *   - No modifica reglas de confirmación de pedidos.
 *   - Fix pequeño, aislado, presentación-only.
 */

/**
 * @typedef {'LOADING' | 'READY' | 'EMPTY' | 'ERROR'} StatCardState
 *
 * @typedef {Object} StatCardInput
 * @property {boolean} loaded - true si llegó al menos un server snapshot y los datos derivados ya están computados.
 * @property {boolean} [error] - true si onSnapshot disparó error o fetch falló (default false).
 * @property {number | null} [value] - el valor derivado post-load (default null).
 *
 * @typedef {Object} StatCardView
 * @property {StatCardState} state
 * @property {string} text - qué mostrar como contenido del número.
 * @property {boolean} isLoading - si el skeleton CSS debe estar activo.
 * @property {boolean} isError - si el error-state CSS debe estar activo.
 * @property {string} [title] - tooltip opcional (title attribute).
 */

/**
 * Clasifica el estado de una stat-card según sus inputs.
 *
 * Reglas de prioridad (de alta a baja):
 *   1. error === true → ERROR (independiente de loaded/value).
 *   2. !loaded → LOADING (ignoramos value, aún no es confiable).
 *   3. loaded && value finito y > 0 → READY.
 *   4. loaded && value === 0 (o null/NaN) → EMPTY.
 *
 * @param {StatCardInput} input
 * @returns {StatCardState}
 */
export function classifyStatCardState(input) {
  if (!input || typeof input !== 'object') return 'LOADING';
  if (input.error === true) return 'ERROR';
  if (input.loaded !== true) return 'LOADING';
  const v = input.value;
  if (v == null || !Number.isFinite(v) || v === 0) return 'EMPTY';
  return 'READY';
}

/**
 * Construye la vista completa para una stat-card. Agrega text + flags CSS +
 * tooltip. El consumer (index.html updateStats) aplica el result al DOM via
 * `applyStatCardState`.
 *
 * Distinción clave vs. el comportamiento previo:
 *   - Antes: HTML inicializaba con "0" hardcoded antes del listener → el VDE
 *     veía "0 Localidades" como si fuera un hecho confirmado.
 *   - Ahora: estado LOADING renderea "—" + skeleton CSS. El VDE entiende
 *     "esto todavía no cargó" en lugar de confiar en un 0 falso.
 *
 * @param {StatCardInput} input
 * @returns {StatCardView}
 */
export function buildStatCardView(input) {
  const state = classifyStatCardState(input);
  switch (state) {
    case 'ERROR':
      return {
        state,
        text: '—',
        isLoading: false,
        isError: true,
        title: 'Error de conexión. Reintentando…',
      };
    case 'LOADING':
      return {
        state,
        text: '—',
        isLoading: true,
        isError: false,
        title: 'Cargando datos…',
      };
    case 'EMPTY':
      return {
        state,
        text: '0',
        isLoading: false,
        isError: false,
        title: 'Sin resultados para el filtro actual.',
      };
    // READY
    default: {
      const v = Number(input.value);
      return {
        state,
        text: Number.isFinite(v) ? String(v) : '—',
        isLoading: false,
        isError: false,
      };
    }
  }
}

/**
 * Aplica una StatCardView al elemento DOM. No depende de un DOM real:
 * basta con que el elemento tenga `classList.add/remove`, `textContent` y
 * opcionalmente `closest(selector)`. Testeado con mocks ligeros.
 *
 * @param {*} el — elemento con className/classList/textContent (puede ser mock).
 * @param {StatCardView} view
 * @returns {void}
 */
export function applyStatCardState(el, view) {
  if (!el || !view) return;
  const list = el.classList;
  if (list && typeof list.toggle === 'function') {
    list.toggle('is-loading', view.isLoading === true);
    list.toggle('is-error', view.isError === true);
  } else if (list && typeof list.add === 'function' && typeof list.remove === 'function') {
    if (view.isLoading) list.add('is-loading');
    else list.remove('is-loading');
    if (view.isError) list.add('is-error');
    else list.remove('is-error');
  }
  if ('textContent' in el) {
    el.textContent = view.text;
  }
  // Propagar a .stat-box padre si existe (para el shimmer de la card entera).
  let box = null;
  if (typeof el.closest === 'function') {
    try {
      box = el.closest('.stat-box');
    } catch (_e) {
      box = null;
    }
  }
  if (box && box.classList && typeof box.classList.toggle === 'function') {
    box.classList.toggle('is-loading', view.isLoading === true);
    box.classList.toggle('is-error', view.isError === true);
    if (view.title) {
      try {
        box.title = view.title;
      } catch (_e) {
        /* ignore read-only mocks */
      }
    }
  }
}

/**
 * Helper combinado: clasifica + aplica en una llamada. Útil para el call-site
 * en index.html updateStats() — reemplaza el `el.textContent = value` directo.
 *
 * @param {*} el
 * @param {StatCardInput} input
 * @returns {StatCardView} la vista aplicada (para test/log).
 */
export function renderStatCard(el, input) {
  const view = buildStatCardView(input);
  applyStatCardState(el, view);
  return view;
}
