// @ts-check
/**
 * Master Clientes: empleados (compras internas) mezclados con las tiendas.
 * Es empleado si su CardCode SAP empieza con EMPL o si se lo cargó con
 * "Empleado" en la columna Vendedor.
 */

/**
 * @param {{ vendor?: any, sapCardCode?: any } | null | undefined} e
 * @returns {boolean}
 */
export function esEmpleadoMaster(e) {
  if (!e) return false;
  return (
    String(e.vendor || '')
      .trim()
      .toUpperCase() === 'EMPLEADO' || /^EMPL/i.test(String(e.sapCardCode || '').trim())
  );
}

/**
 * @template T
 * @param {T[]} entries
 * @param {boolean} ocultar
 * @returns {{ visibles: T[], empleados: number }} `empleados`: cuántos hay en
 *   la lista, se oculten o no.
 */
export function separarEmpleados(entries, ocultar) {
  const tiendas = entries.filter((e) => !esEmpleadoMaster(/** @type {any} */ (e)));
  return {
    visibles: ocultar ? tiendas : entries,
    empleados: entries.length - tiendas.length,
  };
}
