// @ts-check
/**
 * Plan de demanda: textos y validaciones de la grilla. Puro, sin DOM.
 */
import { matchesAllTokens } from './search.js';

const TOPE = 99999;
const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

/**
 * @param {string} texto
 * @returns {{ ok: true, valor: number } | { ok: false, mensaje: string }}
 */
export function validarCantidad(texto) {
  const t = String(texto ?? '').trim();
  if (t === '') return { ok: true, valor: 0 };
  if (/^\d{1,5}$/.test(t) && Number(t) <= TOPE) return { ok: true, valor: Number(t) };
  return { ok: false, mensaje: 'Poné un número entero, sin puntos ni comas' };
}

/**
 * @param {{ code: string, desc: string }[]} productos
 * @param {string} q
 * @param {Set<string>} yaEnPlan
 * @param {number} [limite]
 * @returns {{ code: string, desc: string, enPlan: boolean }[]}
 */
export function buscarArticulos(productos, q, yaEnPlan, limite = 30) {
  if (String(q ?? '').trim().length < 2) return [];
  const out = [];
  for (const p of productos || []) {
    const code = String(p?.code ?? '');
    const desc = String(p?.desc ?? '');
    if (!code || !matchesAllTokens(`${code} ${desc}`, q)) continue;
    out.push({ code, desc, enPlan: yaEnPlan.has(code.trim().toUpperCase()) });
    if (out.length >= limite) break;
  }
  return out;
}

/**
 * @param {'guardando'|'guardado'|'error'|'quieto'} estado
 * @param {number} [ms]
 */
export function textoEstado(estado, ms) {
  if (estado === 'guardando') return 'Guardando…';
  if (estado === 'error') return 'No se guardó, tocá para reintentar';
  if (estado === 'guardado') {
    const hora = new Intl.DateTimeFormat('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(ms ?? Date.now()));
    return `✓ Guardado ${hora}`;
  }
  return '';
}

/** @param {string} mes 'AAAA-MM' */
export function nombreMes(mes) {
  const [a, m] = String(mes).split('-');
  return `${MESES[Number(m) - 1] ?? '?'} ${String(a).slice(2)}`;
}

/** @param {any} e */
export function mensajeError(e) {
  const c = String(e?.code ?? '');
  if (c.includes('permission-denied')) return 'La sección está apagada por ahora o no tenés acceso';
  if (c.includes('resource-exhausted')) return 'Muchos cambios seguidos: esperá un minuto';
  if (c.includes('not-found')) return 'Ese artículo no está en el catálogo';
  return 'No se pudo conectar. Probá de nuevo';
}

/**
 * @param {string} mes 'AAAA-MM'
 * @param {number} k
 * @returns {string}
 */
export function sumarMesesVista(mes, k) {
  const [a, m] = String(mes).split('-').map(Number);
  const t = a * 12 + (m - 1) + k;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

/**
 * Meses del horizonte a los que el artículo ya no llega: el mes de hoy más el
 * plazo todavía no alcanzó ese mes.
 * @param {string} hoy 'AAAA-MM-DD' (Argentina)
 * @param {number|null} plazo meses
 * @param {string[]} meses
 * @returns {Set<string>}
 */
export function mesesTarde(hoy, plazo, meses) {
  if (!Number.isInteger(plazo) || /** @type {number} */ (plazo) < 1) return new Set();
  const llega = sumarMesesVista(String(hoy).slice(0, 7), /** @type {number} */ (plazo));
  return new Set(meses.filter((m) => m < llega));
}

/**
 * @param {number} plazo
 * @param {string} hoy 'AAAA-MM-DD'
 */
export function avisoTarde(plazo, hoy) {
  const llega = nombreMes(sumarMesesVista(String(hoy).slice(0, 7), plazo));
  return `⚠ Este artículo tarda ${plazo} ${plazo === 1 ? 'mes' : 'meses'} en llegar: lo que pongas antes de ${llega} puede no llegar.`;
}

/**
 * @param {string} texto
 * @returns {{ ok: true, valor: number|null } | { ok: false, mensaje: string }}
 */
export function validarPlazo(texto) {
  const t = String(texto ?? '').trim();
  if (t === '') return { ok: true, valor: null };
  if (/^\d{1,2}$/.test(t) && Number(t) >= 1 && Number(t) <= 24)
    return { ok: true, valor: Number(t) };
  return { ok: false, mensaje: 'Poné meses enteros, de 1 a 24' };
}
