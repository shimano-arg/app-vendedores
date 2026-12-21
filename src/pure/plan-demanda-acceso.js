// @ts-check
/**
 * Plan de demanda: quién entra, quién carga y quién ve todo.
 *
 * Espejo exacto en functions/core/plan-demanda-acceso.js: la app lo usa para mostrar
 * el botón y el servidor para responder.
 */

/**
 * Con el interruptor prendido, vendedores e internos cargan su propio plan;
 * admin y gerente ven el de todos sin editarlo y, como compras, cargan los
 * plazos de llegada.
 * @param {{ flags: any, rol: unknown, vendedor: unknown }} x
 * @returns {{ entra: boolean, carga: boolean, veTodo: boolean, compras: boolean }}
 */
export function accesoPlanDemanda({ flags, rol, vendedor }) {
  const nada = { entra: false, carga: false, veTodo: false, compras: false };
  if (flags?.plan_demanda_enabled !== true) return nada;
  const r = String(rol || '').toLowerCase();
  if (r === 'admin' || r === 'gerente')
    return { entra: true, carga: false, veTodo: true, compras: true };
  if ((r === 'vendedor' || r === 'interno') && String(vendedor || '').trim() !== '')
    return { entra: true, carga: true, veTodo: false, compras: false };
  return nada;
}

/**
 * Configuración con valores por defecto.
 * @param {any} doc app_config/plan_demanda_config
 * @returns {{ horizonteMeses: number, pausado: boolean, administracion: string[] }}
 */
export function normalizarConfigPlan(doc) {
  const h = doc?.horizonteMeses;
  return {
    horizonteMeses: Number.isInteger(h) && h >= 1 && h <= 24 ? h : 12,
    pausado: doc?.pausado === true,
    administracion: Array.isArray(doc?.administracion)
      ? doc.administracion.filter((/** @type {unknown} */ u) => typeof u === 'string' && u !== '')
      : [],
  };
}
