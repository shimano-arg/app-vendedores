// @ts-check
/** Forecast: cuenta del recomendado de compra y columnas de la tabla y del Excel. */

/** Meses de demanda que cubre la compra. */
export const MESES_COMPRA = 7;

/**
 * Lo que falta para cubrir la demanda, redondeado hacia arriba al MOQ. La
 * demanda es la mayor entre la venta habitual y lo que piden los vendedores.
 * @param {{ stock: number, transito: number, forecast: number, backorder: number,
 *   ventaMensual: number, planDemanda: number|null, moq: number }} x
 *   `planDemanda` null si no se pudo leer
 */
export function calcularCompra(x) {
  const demanda = Math.max(x.ventaMensual * MESES_COMPRA, x.planDemanda ?? 0);
  const falta = demanda + x.backorder - x.stock - x.transito - x.forecast;
  if (falta <= 0) return 0;
  return x.moq > 0 ? Math.ceil(falta / x.moq) * x.moq : Math.ceil(falta);
}

/** @type {{ titulo: string, campo: string, ayuda?: string, ancho: number }[]} */
export const COLUMNAS = [
  { titulo: 'Fam', campo: 'familia', ancho: 14 },
  { titulo: 'SKU', campo: 'sku', ancho: 18 },
  { titulo: 'Descripción', campo: 'description', ancho: 40 },
  { titulo: 'MOQ', campo: 'moq', ayuda: 'Compra mínima', ancho: 8 },
  { titulo: 'Stock', campo: 'stockLibre', ayuda: 'Depósito 11', ancho: 8 },
  { titulo: 'Tránsito', campo: 'enTransito', ayuda: 'Depósito 12', ancho: 10 },
  { titulo: 'Backorder', campo: 'backorder', ancho: 11 },
  { titulo: 'Vta/mes', campo: 'ventaMensual', ayuda: 'Promedio últimos 3 meses', ancho: 10 },
  {
    titulo: 'Forecast',
    campo: 'salesPlanFut',
    ayuda: 'Suma del Sales Plan desde el mes actual',
    ancho: 10,
  },
  {
    titulo: 'Plan de demanda',
    campo: 'planDemanda',
    ayuda: `Lo que cargaron todos los vendedores para los próximos ${MESES_COMPRA} meses`,
    ancho: 16,
  },
  {
    titulo: 'Recomendado',
    campo: 'recomendado',
    ayuda: `La mayor entre Vta/mes × ${MESES_COMPRA} y Plan de demanda, más Backorder, menos Stock, Tránsito y Forecast. Redondeado al MOQ.`,
    ancho: 13,
  },
];
