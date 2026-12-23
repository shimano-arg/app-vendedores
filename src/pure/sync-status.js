// @ts-check
/**
 * Estado de las sincronizaciones para el Panel de Control. Los datos los
 * escribe functions/core/sync-status-core.js en `app_config/sync_status`.
 */

import { esHorarioHabil } from './horario-habil.js';

/**
 * `cadaMin`: lo máximo que debería pasar entre dos corridas. `frecuencia`: texto
 * a mostrar cuando el horario no es parejo. `cadaMinFuera`: frecuencia de noche y
 * los domingos (functions/core/horario-habil.js), si el proceso baja el ritmo. Las claves `gh...` son trabajos de
 * GitHub; sus horarios están en functions/core/reloj-github-core.js.
 * @type {ReadonlyArray<{clave: string, nombre: string, ruta: string, cadaMin: number, cadaMinFuera?: number, frecuencia?: string}>}
 */
export const SINCRONIZACIONES = /* @__PURE__ */ Object.freeze([
  {
    clave: 'plannerRapido',
    nombre: 'Órdenes, facturas y cobros nuevos',
    ruta: 'SAP → App',
    cadaMin: 1,
    cadaMinFuera: 15,
  },
  {
    clave: 'stock',
    nombre: 'Stock, catálogo y backorder',
    ruta: 'SAP → App',
    cadaMin: 5,
    cadaMinFuera: 20,
  },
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
    clave: 'depositoNur',
    nombre: 'Estado de los envíos en NUR',
    ruta: 'Planilla de NUR → App',
    cadaMin: 10,
    cadaMinFuera: 60,
  },
  {
    clave: 'facturasBq',
    nombre: 'Facturas y notas de crédito',
    ruta: 'SAP → BigQuery',
    cadaMin: 5,
  },
  {
    clave: 'vigentesBq',
    nombre: 'Fichas de clientes para ventas',
    ruta: 'App → BigQuery',
    cadaMin: 60,
  },
  {
    clave: 'resumenVentas',
    nombre: 'Ventas del mes en el Dashboard',
    ruta: 'BigQuery → App',
    cadaMin: 15,
  },
  {
    clave: 'estadisticas',
    nombre: 'Estadísticas de compra por cliente',
    ruta: 'BigQuery → App',
    cadaMin: 1440,
  },
  { clave: 'cartera', nombre: 'Cartera por vendedor', ruta: 'BigQuery → App', cadaMin: 1440 },
  {
    clave: 'recomendados',
    nombre: 'Pedidos recomendados',
    ruta: 'BigQuery → App',
    cadaMin: 1440,
  },
  {
    clave: 'plan_demanda',
    nombre: 'Plan de demanda (referencia)',
    ruta: 'BigQuery → App',
    cadaMin: 1440,
  },
  { clave: 'respaldo', nombre: 'Respaldo de la base', ruta: 'App → Cloud Storage', cadaMin: 1440 },
  { clave: 'relojGithub', nombre: 'Reloj de los trabajos de GitHub', ruta: 'GitHub', cadaMin: 5 },
  {
    clave: 'ghBigQuery',
    nombre: 'Recarga completa para Power BI',
    ruta: 'SAP → BigQuery → App',
    cadaMin: 1440,
    frecuencia: 'todos los días 22:30',
  },
  {
    clave: 'ghBigQueryNovedades',
    nombre: 'Novedades para Power BI',
    ruta: 'SAP → BigQuery → App',
    cadaMin: 3780,
    frecuencia: 'lun a vie 7:30, 10:30, 13:30 y 16:30',
  },
  {
    clave: 'ghPlanVentas',
    nombre: 'Plan de ventas',
    ruta: 'App → BigQuery',
    cadaMin: 1440,
  },
  { clave: 'ghTiposCambio', nombre: 'Tipos de cambio', ruta: 'SAP → BigQuery', cadaMin: 1440 },
  {
    clave: 'ghPrecioPromedio',
    nombre: 'Precio promedio',
    ruta: 'SAP → BigQuery',
    cadaMin: 10080,
    frecuencia: 'lunes',
  },
  { clave: 'ghFunciones', nombre: 'Salud de las funciones', ruta: 'Firebase → Panel', cadaMin: 60 },
  { clave: 'ghCuota', nombre: 'Uso de la base', ruta: 'Firebase → Panel', cadaMin: 60 },
  { clave: 'ghErrores', nombre: 'Errores de la app', ruta: 'Sentry → Panel', cadaMin: 60 },
  {
    clave: 'ghColecciones',
    nombre: 'Crecimiento de la base',
    ruta: 'Firebase → Panel',
    cadaMin: 1440,
  },
  { clave: 'ghArchivos', nombre: 'Uso de archivos', ruta: 'Firebase → Panel', cadaMin: 1440 },
  { clave: 'ghControlZonas', nombre: 'Control de zonas', ruta: 'Control', cadaMin: 1440 },
  {
    clave: 'ghControlAsignacion',
    nombre: 'Control de sobreasignación',
    ruta: 'Control',
    cadaMin: 1440,
  },
  {
    clave: 'ghCorreoStock',
    nombre: 'Correo de stock',
    ruta: 'Correo',
    cadaMin: 4320,
    frecuencia: 'lun a vie 16:00',
  },
  {
    clave: 'ghCorreoRendiciones',
    nombre: 'Correo de rendiciones',
    ruta: 'Correo',
    cadaMin: 7200,
    frecuencia: 'lun y mié 9:00',
  },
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
 * @param {number} [cadaMinFuera] frecuencia de noche y domingos. Se usa si ahora
 *   es fuera de horario o si la última buena fue fuera de horario (al abrir).
 * @returns {{salud: 'green' | 'yellow' | 'red' | 'unknown', texto: string}}
 */
export function evaluarSync(e, cadaMin, ahoraMs, cadaMinFuera) {
  if (!e || !e.ultimaCorrida) return { salud: 'unknown', texto: 'Sin datos' };
  const ultimaOk = Date.parse(e.ultimaOk || '');
  if (cadaMinFuera && (!esHorarioHabil(ahoraMs) || !esHorarioHabil(ultimaOk))) {
    cadaMin = Math.max(cadaMin, cadaMinFuera);
  }
  // Margen: dos vueltas perdidas; nunca menos de 10 minutos.
  const limite = Math.max(cadaMin >= 1440 ? cadaMin + 180 : cadaMin * 3, 10);
  const atrasada = !(ahoraMs - ultimaOk <= limite * 60000);
  if (atrasada) return { salud: 'red', texto: e.ok === false ? 'Falla' : 'Detenida' };
  if (e.ok === false) return { salud: 'yellow', texto: 'Falló la última' };
  if (e.errores > 0) return { salud: 'yellow', texto: 'Con errores' };
  const h = hallazgosVigentes(e);
  if (h) return { salud: 'yellow', texto: `${h.total} para mirar` };
  return { salud: 'green', texto: 'OK' };
}

/**
 * Totales que deja un control al terminar (ej. sobreasignación), si son de la
 * última corrida y encontraron algo. 2026-12-22: antes el control terminaba en
 * "falla" para avisar y el panel lo mostraba en rojo todos los días.
 * @param {any} e
 * @returns {{total: number, texto: string} | null}
 */
export function hallazgosVigentes(e) {
  const h = e && e.hallazgos;
  if (!h || !(Number(h.total) > 0)) return null;
  if (!(Date.parse(h.at || '') >= Date.parse(e.ultimaCorrida || ''))) return null;
  return { total: Number(h.total), texto: String(h.texto || '') };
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
      ...evaluarSync(e, s.cadaMin, ahoraMs, s.cadaMinFuera),
      frecuencia:
        s.frecuencia ||
        (s.cadaMinFuera
          ? `${textoFrecuencia(s.cadaMin)} (de noche y domingos, ${textoFrecuencia(s.cadaMinFuera)})`
          : textoFrecuencia(s.cadaMin)),
      ultimaOk: (e && e.ultimaOk) || null,
      duracionMs: e && e.duracionMs != null ? Number(e.duracionMs) || 0 : null,
      detalle: e
        ? String((e.ok === false && e.error) || hallazgosVigentes(e)?.texto || e.detalle || '')
        : '',
    };
  });
  return { filas, conProblemas: filas.filter((f) => f.salud === 'red').length };
}

/**
 * Hora del último dato, para mostrar en los tableros. Si es de otro día lleva
 * la fecha.
 * @param {unknown} iso
 * @param {number} ahoraMs
 */
export function textoActualizado(iso, ahoraMs) {
  const ms = Date.parse(String(iso || ''));
  if (!Number.isFinite(ms)) return '';
  // Argentina es UTC-3 todo el año.
  const art = (/** @type {number} */ t) => new Date(t - 3 * 3600 * 1000).toISOString();
  const d = art(ms);
  const hora = d.slice(11, 16);
  if (d.slice(0, 10) === art(ahoraMs).slice(0, 10)) return `Actualizado a las ${hora}`;
  return `Actualizado el ${d.slice(8, 10)}/${d.slice(5, 7)} a las ${hora}`;
}
