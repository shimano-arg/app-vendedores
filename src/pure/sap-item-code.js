// @ts-check
/**
 * Código de un producto tal como está escrito en SAP.
 *
 * La app trabaja en mayúsculas, pero SAP tiene algunos códigos con minúsculas y
 * distingue: pedirle la versión en mayúsculas da "no existe" y rechaza el pedido
 * entero. Mismo criterio que `codigosConMinusculas` en functions/core.
 */

/** @type {Record<string, any> | null} */
let ultimaFoto = null;
/** @type {Map<string, string>} */
let reales = new Map();

/**
 * @param {unknown} code
 * @param {Record<string, any> | null | undefined} stock campo `stock` de la foto, sin normalizar
 * @returns {string}
 */
export function codigoComoEnSap(code, stock) {
  const c = String(code || '').trim();
  if (!c || !stock || typeof stock !== 'object') return c;
  if (stock !== ultimaFoto) {
    reales = new Map();
    for (const key of Object.keys(stock)) {
      const real = key.trim();
      const up = real.toUpperCase();
      if (real !== up && !(up in stock)) reales.set(up, real);
    }
    ultimaFoto = stock;
  }
  return reales.get(c.toUpperCase()) || c;
}
