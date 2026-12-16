// @ts-check
/**
 * Estado de las sincronizaciones para el Panel de Control. Los datos los
 * escribe functions/core/sync-status-core.js en `app_config/sync_status`.
 */

/**
 * `cadaMin`: cada cuánto debería correr.
 * @type {ReadonlyArray<{clave: string, nombre: string, ruta: string, cadaMin: number}>}
 */
export const SINCRONIZACIONES = Object.freeze([
  {
    clave: 'plannerRapido',
    nombre: 'Órdenes, facturas y cobros nuevos',
    ruta: 'SAP → App',
    cadaMin: 1,
  },
  { clave: 'stock', nombre: 'Stock, catálogo y backorder', ruta: 'SAP → App', cadaMin: 5 },
  { clave: 'clientes', nombre: 'Clientes', ruta: 'SAP → App', cadaMin: 15 },
  {
    clave: 'facturasPlanner',
    nombre: 'Facturas (revisión completa)',
    ruta: 'SAP → App',
    cadaMin: 15,
  },
  { clave: 'ordenes', nombre: 'Órdenes (revisión completa)', ruta: 'SAP → App', cadaMin: 15 },
  { clave: 'ofertasCerradas', nombre: 'Ofertas cerradas en SAP', ruta: 'SAP → App', cadaMin: 15 },
  {
    clave: 'codigosCliente',
    nombre: 'Código de cliente en pedidos',
    ruta: 'App',
    cadaMin: 15,
  },
  { clave: 'importes', nombre: 'Importes de documentos', ruta: 'SAP → App', cadaMin: 30 },
  { clave: 'cobros', nombre: 'Cobros (revisión completa)', ruta: 'SAP → App', cadaMin: 60 },
  {
    clave: 'facturasBq',
    nombre: 'Facturas y notas de crédito',
    ruta: 'SAP → BigQuery',
    cadaMin: 5,
  },
  {
    clave: 'estadisticas',
    nombre: 'Estadísticas de compra por cliente',
    ruta: 'BigQuery → App',
    cadaMin: 1440,
  },
  { clave: 'cartera', nombre: 'Cartera por vendedor', ruta: 'BigQuery → App', cadaMin: 1440 },
  { clave: 'respaldo', nombre: 'Respaldo de la base', ruta: 'App → Cloud Storage', cadaMin: 1440 },
]);

/** @param {number} min */
export function textoFrecuencia(min) {
  if (min < 60) return `cada ${min} min`;
  if (min < 1440) return min === 60 ? 'cada hora' : `cada ${Math.round(min / 60)} h`;
  return '1 vez por día';
}

/**
 * Verde: corrió a tiempo y sin errores. Amarillo: la última falló o tuvo
 * errores parciales, pero hay una buena reciente. Rojo: pasó demasiado tiempo
 * desde la última buena. Gris: todavía no informó.
 *
 * @param {any} e
 * @param {number} cadaMin
 * @param {number} ahoraMs
 * @returns {{salud: 'green' | 'yellow' | 'red' | 'unknown', texto: string}}
 */
export function evaluarSync(e, cadaMin, ahoraMs) {
  if (!e || !e.ultimaCorrida) return { salud: 'unknown', texto: 'Sin datos' };
  const ultimaOk = Date.parse(e.ultimaOk || '');
  // Margen: dos vueltas perdidas; nunca menos de 10 minutos.
  const limite = Math.max(cadaMin >= 1440 ? cadaMin + 180 : cadaMin * 3, 10);
  const atrasada = !(ahoraMs - ultimaOk <= limite * 60000);
  if (atrasada) return { salud: 'red', texto: e.ok === false ? 'Falla' : 'Detenida' };
  if (e.ok === false) return { salud: 'yellow', texto: 'Falló la última' };
  if (e.errores > 0) return { salud: 'yellow', texto: 'Con errores' };
  return { salud: 'green', texto: 'OK' };
}

/**
 * @param {any} doc contenido de app_config/sync_status
 * @param {number} ahoraMs
 */
export function resumirSincronizaciones(doc, ahoraMs) {
  const syncs = (doc && doc.syncs) || {};
  const filas = SINCRONIZACIONES.map((s) => {
    const e = syncs[s.clave] || null;
    return {
      ...s,
      ...evaluarSync(e, s.cadaMin, ahoraMs),
      frecuencia: textoFrecuencia(s.cadaMin),
      ultimaOk: (e && e.ultimaOk) || null,
      duracionMs: e ? Number(e.duracionMs) || 0 : null,
      detalle: e ? String((e.ok === false && e.error) || e.detalle || '') : '',
    };
  });
  return { filas, conProblemas: filas.filter((f) => f.salud === 'red').length };
}
