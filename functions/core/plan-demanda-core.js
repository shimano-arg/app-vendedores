// @ts-check
/**
 * Plan de demanda: cálculos puros. Sin Firestore, BigQuery ni fechas con zona
 * horaria: los meses van como texto 'AAAA-MM' y las fechas como 'AAAA-MM-DD',
 * ya en hora de Argentina.
 */

/** Valor que SAP usa de relleno en las fechas de las órdenes de compra. */
const FECHA_RELLENO = '2028-12-25';

/**
 * Clave del vendedor como la usan las facturas: mayúsculas, sin tildes y con
 * guion bajo en lugar de espacios.
 * @param {unknown} s
 */
export function normalizarVendorKey(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
}

/**
 * Suma (o resta) meses a 'AAAA-MM'.
 * @param {string} mes
 * @param {number} k
 */
export function sumarMeses(mes, k) {
  const total = Number(mes.slice(0, 4)) * 12 + Number(mes.slice(5, 7)) - 1 + k;
  const anio = Math.floor(total / 12);
  return `${anio}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/**
 * Los n meses que siguen al de hoy.
 * @param {string} hoy 'AAAA-MM-DD'
 * @param {number} n
 */
export function mesesHorizonte(hoy, n) {
  return Array.from({ length: n }, (_, i) => sumarMeses(hoy.slice(0, 7), i + 1));
}

/** @param {unknown} v */
function fechaValida(v) {
  const s = String(v ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s === FECHA_RELLENO) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

/**
 * Fecha de llegada de una línea de orden de compra: la prometida, si no la
 * pedida, si no la de envío.
 * @param {{ U_proDate?: unknown, U_reqDate?: unknown, ShipDate?: unknown }} linea
 * @returns {string|null}
 */
export function fechaLlegadaOC(linea) {
  return (
    fechaValida(linea.U_proDate) ?? fechaValida(linea.U_reqDate) ?? fechaValida(linea.ShipDate)
  );
}

/**
 * Plazo en meses según las órdenes de compra: mediana entre la emisión y la
 * fecha pedida. Con cantidad par, el promedio de los dos del medio hacia arriba.
 * @param {{ docDate: string, reqDate: string|null }[]} lineas
 * @returns {number|null}
 */
export function plazoSugerido(lineas) {
  const difs = [];
  for (const l of lineas) {
    const doc = fechaValida(l.docDate);
    const req = fechaValida(l.reqDate);
    if (!doc || !req) continue;
    const d =
      (Number(req.slice(0, 4)) - Number(doc.slice(0, 4))) * 12 +
      Number(req.slice(5, 7)) -
      Number(doc.slice(5, 7));
    if (d >= 0) difs.push(d);
  }
  if (!difs.length) return null;
  difs.sort((a, b) => a - b);
  const m = difs.length >> 1;
  return difs.length % 2 ? difs[m] : Math.ceil((difs[m - 1] + difs[m]) / 2);
}

/**
 * Sugerencia de compra de un artículo, mes por mes.
 * @param {{
 *   meses: string[],
 *   planeado: Record<string, number>,
 *   stockLibre: number,
 *   llegadas: { fecha: string|null, uds: number }[],
 *   hoy: string,
 *   plazoMeses: number|null,
 * }} x
 */
export function calcularSugerencia({ meses, planeado, stockLibre, llegadas, hoy, plazoMeses }) {
  /** @type {{ fecha: string, uds: number }[]} */
  const conFecha = [];
  let sinFecha = 0;
  for (const l of llegadas) {
    const uds = Math.max(0, Number(l.uds) || 0);
    const fecha = fechaValida(l.fecha);
    if (fecha) conFecha.push({ fecha, uds });
    else sinFecha += uds;
  }
  const hayPlazo = typeof plazoMeses === 'number' && plazoMeses >= 0;
  const llegaria = hayPlazo ? sumarMeses(hoy.slice(0, 7), /** @type {number} */ (plazoMeses)) : '';
  let acumulado = 0;
  let total = 0;
  const filas = meses.map((mes) => {
    const p = Math.max(0, Math.floor(Number(planeado[mes]) || 0));
    acumulado += p;
    const inicio = `${mes}-01`;
    const llega = conFecha.reduce((s, l) => (l.fecha < inicio ? s + l.uds : s), 0);
    const disponible = Math.max(0, Number(stockLibre) || 0) + llega;
    const sugerido = Math.max(0, acumulado - disponible - total);
    total += sugerido;
    return {
      mes,
      planeado: p,
      acumulado,
      disponible,
      sugerido,
      pedirAntesDe: hayPlazo ? sumarMeses(mes, -(/** @type {number} */ (plazoMeses))) : null,
      tarde: hayPlazo && p > 0 && llegaria > mes,
    };
  });
  return { filas, total, sinFecha };
}

/**
 * Código de artículo que sirve como parte de un id: sin '_' al principio o al
 * final ni '__', porque el id del plan es `${clave}__${código}` y no puede
 * quedar ambiguo con la clave de otro vendedor. Tampoco '/', que cortaría la ruta.
 */
export const CODIGO_ARTICULO = /^(?!_)(?!.*__)(?!.*_$)[A-Z0-9._-]{1,40}$/;
