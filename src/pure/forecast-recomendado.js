// @ts-check
/** Forecast: mes a pedir, recomendado de compra y columnas de la tabla y del Excel. */

const NOMBRES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

/** @param {string} mes 'YYYY-MM' */
function siguiente(mes) {
  const [a, m] = mes.split('-').map(Number);
  return m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, '0')}`;
}

/** @param {string} mes 'YYYY-MM' */
export function nombreMes(mes) {
  const [a, m] = mes.split('-').map(Number);
  return `${NOMBRES[m - 1]} ${a}`;
}

/**
 * Meses después de `desde`, hasta `hasta` inclusive.
 * @param {string} desde @param {string} hasta
 */
export function mesesEntre(desde, hasta) {
  const r = [];
  for (let m = siguiente(desde); m <= hasta; m = siguiente(m)) r.push(m);
  return r;
}

/**
 * El primer mes sin pedido: el que sigue al último cargado en los Sales Plans.
 * Si un archivo va más atrasado que el otro, manda ese.
 * @param {({ rows?: { months?: Record<string, number> }[] } | null | undefined)[]} planes
 * @param {string} actual mes de hoy
 */
export function mesAPedir(planes, actual) {
  const ultimos = planes.filter(Boolean).map((p) => {
    let ultimo = actual;
    for (const fila of p?.rows || [])
      for (const [mes, n] of Object.entries(fila.months || {}))
        if (Number(n) > 0 && mes > ultimo) ultimo = mes;
    return ultimo;
  });
  return siguiente(ultimos.sort()[0] || actual);
}

/**
 * Venta por mes de los últimos `n` meses cerrados. Un mes sin ventas no está en
 * los datos y cuenta como 0.
 * @param {Record<string, { qty?: number }>|undefined} meses
 * @param {string} actual @param {number} n
 */
export function promedioVenta(meses, actual, n) {
  const [a, m] = actual.split('-').map(Number);
  let suma = 0;
  for (let i = 1; i <= n; i++) {
    const mes = new Date(Date.UTC(a, m - 1 - i, 1)).toISOString().slice(0, 7);
    suma += Number(meses?.[mes]?.qty) || 0;
  }
  return suma / n;
}

/**
 * Backorder que no alcanza a entregarse con el stock, el tránsito y lo pedido
 * hasta el mes `objetivo`.
 * @param {{ stock: number, transito: number, backorder: number,
 *   forecast: Record<string, number>, actual: string, objetivo: string }} x
 */
export function backorderSinCubrir(x) {
  const pedido = [x.actual, ...mesesEntre(x.actual, x.objetivo)].reduce(
    (s, m) => s + (Number(x.forecast[m]) || 0),
    0
  );
  return Math.max(0, x.backorder - x.stock - x.transito - pedido);
}

/**
 * Lo que falta para el mes `objetivo`, más el backorder sin cubrir. Avanza mes a mes con lo ya pedido y la
 * demanda (la mayor entre la venta habitual y lo que piden los vendedores); lo
 * que haya faltado para vender en los meses anteriores no se acumula.
 * @param {{ stock: number, transito: number, backorder: number, ventaMensual: number,
 *   forecast: Record<string, number>, plan: Record<string, number>|null, moq: number,
 *   actual: string, objetivo: string }} x `plan` null si no se pudo leer
 */
export function recomendarMes(x) {
  const pedido = (/** @type {string} */ m) => Number(x.forecast[m]) || 0;
  // Lo que llega se entrega primero al backorder; lo que sobra queda para vender.
  let espera = x.backorder;
  let queda = 0;
  const entra = (/** @type {number} */ n) => {
    const entrega = Math.min(n, espera);
    espera -= entrega;
    queda += n - entrega;
  };
  entra(x.stock + x.transito + pedido(x.actual));
  let falta = 0;
  for (const m of mesesEntre(x.actual, x.objetivo)) {
    entra(pedido(m));
    const saldo = queda - Math.max(x.ventaMensual, Number(x.plan?.[m]) || 0);
    falta = Math.max(0, -saldo);
    queda = Math.max(0, saldo);
  }
  // El promedio de venta trae decimales: evita sumar una unidad por redondeo.
  const n = falta + espera - 1e-9;
  if (n <= 0) return 0;
  return x.moq > 0 ? Math.ceil(n / x.moq) * x.moq : Math.ceil(n);
}

/** Estado del Sales Plan: 'DISC 27 1H', 'Discontinued'. @param {unknown} estado */
export function esDescontinuado(estado) {
  return /^\s*disc/i.test(String(estado ?? ''));
}

/** @type {{ titulo: string, campo: string, ayuda?: string, ancho: number }[]} */
export const COLUMNAS = [
  { titulo: 'Fam', campo: 'familia', ancho: 14 },
  { titulo: 'SKU', campo: 'sku', ancho: 18 },
  { titulo: 'Descripción', campo: 'description', ancho: 40 },
  {
    titulo: 'Disc',
    campo: 'disc',
    ayuda: 'DISC: descontinuado, según la primera columna del Sales Plan o marcado a mano',
    ancho: 8,
  },
  { titulo: 'MOQ', campo: 'moq', ayuda: 'Compra mínima', ancho: 8 },
  { titulo: 'Stock', campo: 'stockLibre', ayuda: 'Depósito 11', ancho: 8 },
  { titulo: 'Tránsito', campo: 'enTransito', ayuda: 'Depósito 12', ancho: 10 },
  { titulo: 'Backorder', campo: 'backorder', ayuda: 'Backorder de la app', ancho: 11 },
  {
    titulo: 'Vta prom 3m',
    campo: 'venta3',
    ayuda: 'Venta por mes, promedio de los últimos 3 meses cerrados. Es la que usa el recomendado.',
    ancho: 12,
  },
  {
    titulo: 'Vta prom 6m',
    campo: 'venta6',
    ayuda: 'Venta por mes, promedio de los últimos 6 meses cerrados',
    ancho: 12,
  },
  {
    titulo: 'Forecast',
    campo: 'salesPlanFut',
    ayuda: 'Suma del Sales Plan desde el mes actual',
    ancho: 10,
  },
  {
    titulo: 'Plan de demanda',
    campo: 'planDemanda',
    ayuda: 'Lo que cargaron todos los vendedores hasta el mes recomendado',
    ancho: 16,
  },
  {
    titulo: 'Recomendado',
    campo: 'recomendado',
    ayuda:
      'Lo que falta para el mes recomendado más el backorder sin cubrir, redondeado al MOQ. Los DISC no se recomiendan.',
    ancho: 13,
  },
];
