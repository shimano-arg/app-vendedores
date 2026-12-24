// @ts-check

/**
 * Texto de disponibilidad para el celular, donde no hay tooltip que explique el
 * punto de color del buscador de productos. Mismo criterio que ese punto.
 *
 * @param {boolean | null} hayStock Resultado de hasStock (null = sin datos).
 * @param {number | null} disponible Unidades libres para la venta.
 * @param {number | null} transito Unidades en tránsito.
 * @returns {{ texto: string, clase: 'ok' | 'bo' | 'na' }}
 */
export function etiquetaStock(hayStock, disponible, transito) {
  if (hayStock === null) return { texto: 'Sin datos de stock', clase: 'na' };
  const libres = Number(disponible) || 0;
  if (hayStock && libres > 0) {
    return { texto: libres === 1 ? '1 disponible' : `${libres} disponibles`, clase: 'ok' };
  }
  const enCamino = Number(transito) || 0;
  return {
    texto: enCamino > 0 ? `Va a backorder · ${enCamino} en tránsito` : 'Va a backorder',
    clase: 'bo',
  };
}
