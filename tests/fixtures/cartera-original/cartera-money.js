// @ts-nocheck
// COPIA CONGELADA de src/pure/cartera-money.js (commit 0cd4272a). No editar: es la referencia de paridad de la migración.
// @ts-check
/**
 * Importes de la pantalla Cartera. Un negativo es saldo a favor del cliente:
 * se muestra entero (`-$399.300`), no abreviado.
 * @param {number | null | undefined} n
 * @returns {string}
 */
export function fmtMoney(n) {
  const entero = Math.round(Number(n) || 0);
  if (entero < 0) return `-$${String(-entero).replace(/\B(?=(\d{3})+$)/g, '.')}`;
  if (!n || n <= 0) return '-';
  if (n >= 1_000_000) return `$ ${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$ ${(n / 1_000).toFixed(0)}k`;
  return `$ ${n}`;
}
