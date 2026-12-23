// Ejecuta el tablero del Planner que vive dentro de index.html, sin navegador.
// Toma el código real del archivo: si cambia ahí, cambia acá.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { computeColumn } from '../../../src/domains/planner/compute-column.js';
import * as plannerGrupos from '../../../src/domains/planner/grupos.js';
import { esHorarioHabil } from '../../../src/pure/horario-habil.js';
import { escapeHtml } from '../../../src/pure/normalize.js';
import * as parseDateFlexible from '../../../src/pure/parse-date-flexible.js';
import * as edad from '../../../src/pure/planner-column-age.js';

const html = readFileSync(resolve(__dirname, '../../../index.html'), 'utf8');

function tramo(desde, hasta) {
  const i = html.indexOf(desde);
  const j = html.indexOf(hasta, i);
  if (i < 0 || j < 0) throw new Error(`index.html: no está el tramo ${desde} … ${hasta}`);
  return html.slice(i, j);
}

const codigo = [
  tramo('function computeColumn(pedido', 'function renderPlannerMonthFilterOptions('),
  tramo('var unsubPlannerPedidos = null;', 'const PLANNER_COLUMNS = [').split('\n\n')[0],
  tramo('var plannerShowClosed = (', '\n'),
  tramo('const PLANNER_COLUMNS = [', 'async function togglePlannerWaitlistState('),
  tramo('function _plannerFmtDate(ts)', '// v1231 (2026-10-09): modal detalle de columna'),
  tramo('function _plannerFmtDateTime(ts)', 'async function resendPlannerNotif('),
].join('\n');

/** Función de columna de index.html, para compararla con las otras dos copias. */
export const computeColumnDeIndex = new Function(
  `${tramo('function computeColumn(pedido', '// v1014 (2026-09-22): filtro de mes')}; return computeColumn;`
)();

/**
 * @param {{pedidos?: any[], espera?: any[], syncStatus?: any, rol?: string}} datos
 */
export function armarTablero({
  pedidos = [],
  espera = [],
  syncStatus = null,
  rol = 'gerente',
} = {}) {
  const elementos = {};
  const elemento = (id) => {
    elementos[id] ||= {
      id,
      innerHTML: '',
      textContent: '',
      style: {},
      dataset: {},
      querySelectorAll: () => [],
    };
    return elementos[id];
  };
  const conocidos = [
    'planner-kanban-root',
    'planner-modal',
    'planner-modal-title',
    'planner-modal-body',
  ];
  const document = {
    getElementById: (id) => (conocidos.includes(id) ? elemento(id) : null),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const avisos = [];
  const guardados = [];
  const window = {
    plannerGrupos,
    SYNC_STATUS: syncStatus,
    __phase0: { pure: { ...edad, computeColumn, parseDateFlexible, esHorarioHabil } },
  };
  const api = new Function(
    'window',
    'document',
    'localStorage',
    'escapeHtml',
    'escapeAttr',
    'userRole',
    'assignedVendor',
    'alert',
    'renderPlannerMonthFilterOptions',
    'renderPlannerModalLineas',
    'renderPlannerModalAdjuntos',
    'requestAnimationFrame',
    `${codigo}
    return { ev: (c) => eval(c) };`
  )(
    window,
    document,
    { getItem: () => null, setItem() {} },
    escapeHtml,
    escapeHtml,
    rol,
    '',
    (m) => avisos.push(m),
    () => {},
    () => '',
    () => '',
    () => {}
  );
  const cache = api.ev('plannerPedidosCache');
  for (const p of pedidos) cache.set(p.id, p);
  const cacheEspera = api.ev('plannerWaitlistCache');
  for (const w of espera) cacheEspera.set(w.id, w);
  return {
    ev: api.ev,
    window,
    avisos,
    guardados,
    elemento,
    pintar() {
      api.ev('renderPlannerKanban()');
      return elemento('planner-kanban-root').innerHTML;
    },
  };
}

/** Columnas del HTML: clave, cantidad, subtotal y pedidos que muestra. */
export function leerColumnas(htmlTablero) {
  return htmlTablero
    .split('<div class="planner-col" data-col="')
    .slice(1)
    .map((t) => ({
      clave: t.slice(0, t.indexOf('"')),
      cantidad: Number(/planner-col-count">(\d+)/.exec(t)?.[1]),
      subtotal: Number((/planner-col-subtotal">([^<]*)/.exec(t)?.[1] || '').replace(/\D/g, '')),
      pedidos: [...t.matchAll(/data-pedido-id="([^"]*)"/g)].map((m) => m[1]),
      html: t,
    }));
}
