// @ts-check
/**
 * Resumen de ventas del mes en curso para el tablero "Dashboard"
 * (colección `sap_snapshot`, un documento por vendedor y mes).
 *
 * Lo escribía solo la corrida de BigQuery, cinco veces por día, mientras las
 * facturas entran cada 5 minutos: el tablero quedaba horas atrás. Esta función
 * recalcula el mes cuando entraron facturas o notas de crédito. La corrida
 * (scripts/sync_sap_to_bigquery.py) sigue rehaciendo el año completo.
 *
 * Solo escribe lo que cambió: cada escritura la leen todos los que tienen la
 * app abierta.
 *
 * Interruptor: app_config/feature_flags.resumen_ventas_disabled = true.
 */

const DS = 'app-vendedores-shimano.shimano_app';
export const RESUMEN_DOC = 'app_config/resumen_ventas';

/** @typedef {{anio: number, mes: number}} Mes */

/** Fecha del último cambio de cada tabla. No recorre datos. */
export const SQL_CAMBIOS = `SELECT
  MAX(IF(table_id = 'sap_invoices_raw', last_modified_time, NULL)) AS facturas,
  MAX(IF(table_id = 'sap_credit_notes_raw', last_modified_time, NULL)) AS notas
FROM \`${DS}.__TABLES__\``;

/** @param {Mes} m */
const clave = (m) => `${m.anio}_${String(m.mes).padStart(2, '0')}`;

/** @param {Mes} m */
function rango(m) {
  const dia1 = (/** @type {number} */ a, /** @type {number} */ b) =>
    `'${a}-${String(b).padStart(2, '0')}-01'`;
  const fin = m.mes === 12 ? dia1(m.anio + 1, 1) : dia1(m.anio, m.mes + 1);
  return `doc_date >= ${dia1(m.anio, m.mes)} AND doc_date < ${fin}`;
}

/** Mismas familias que la corrida de BigQuery. @param {Mes} m */
export function sqlLineasDelMes(m) {
  const f = (/** @type {string} */ fam, /** @type {string} */ n) =>
    `SUM(IF(fam = '${fam}', importe, 0)) AS ${n}_neto, SUM(IF(fam = '${fam}', cantidad, 0)) AS ${n}_uds`;
  return `SELECT vendedor, SUM(importe) AS importe, SUM(cantidad) AS unidades,
  ${f('REEL', 'reel')},
  ${f('CANAS', 'canas')},
  ${f('LINEAS', 'lineas')}
FROM (
  SELECT assigned_vendor AS vendedor, importe_linea_ars AS importe, cantidad,
    CASE
      WHEN UPPER(familia) = 'REEL' THEN 'REEL'
      WHEN UPPER(familia) = 'CAÑAS' THEN 'CANAS'
      ELSE 'LINEAS'
    END AS fam
  FROM \`${DS}.v_ventas_lineas\`
  WHERE assigned_vendor IS NOT NULL AND ${rango(m)}
)
GROUP BY vendedor`;
}

/** @param {Mes} m */
export function sqlNotasDelMes(m) {
  return `SELECT assigned_vendor AS vendedor, SUM(doc_total) AS ncs_ars, COUNT(*) AS ncs
FROM \`${DS}.v_facturas_sap\`
WHERE assigned_vendor IS NOT NULL AND doc_kind = 'CREDIT_NOTE'
  AND COALESCE(cancelled, 'tNO') = 'tNO' AND ${rango(m)}
GROUP BY vendedor`;
}

/** @param {number} nowMs @returns {Mes} */
export function mesArgentina(nowMs) {
  // Argentina es UTC-3 todo el año.
  const d = new Date(nowMs - 3 * 3600 * 1000);
  return { anio: d.getUTCFullYear(), mes: d.getUTCMonth() + 1 };
}

/** @param {string} vendedor @param {Mes} m */
export const idResumen = (vendedor, m) =>
  `${vendedor.replace(/ /g, '_').toUpperCase()}_${clave(m)}`;

const num = (/** @type {unknown} */ v) => Number(v) || 0;
const par = (/** @type {unknown} */ neto, /** @type {unknown} */ uds) => ({
  neto: num(neto),
  uds: num(uds),
});

/**
 * ¿Lo guardado ya dice lo mismo? Tolera el redondeo de las sumas.
 * @param {any} nuevo @param {any} viejo @returns {boolean}
 */
function igual(nuevo, viejo) {
  if (nuevo && typeof nuevo === 'object')
    return Boolean(viejo) && Object.keys(nuevo).every((k) => igual(nuevo[k], viejo[k]));
  if (typeof nuevo === 'number')
    return typeof viejo === 'number' && Math.abs(nuevo - viejo) < 0.005;
  return nuevo === viejo;
}

/** @param {string} vendorKey @param {Mes} m */
const enCero = (vendorKey, m) => ({
  vendorKey,
  ...m,
  facturadoArsNeto: 0,
  facturadoArsBruto: 0,
  ncsArs: 0,
  facturasCount: 0,
  ncsCount: 0,
  unidadesNeto: 0,
  importeLineasArsNeto: 0,
  porFamilia: { REEL: par(0, 0), CANAS: par(0, 0), LINEAS: par(0, 0) },
});

/**
 * @param {{
 *   consultar: (sql: string) => Promise<any[]>,
 *   leerEstado: () => Promise<{facturasHasta?: number, notasHasta?: number, mes?: string} | undefined>,
 *   guardarEstado: (e: Record<string, any>) => Promise<void>,
 *   leerResumenes: (m: Mes) => Promise<Record<string, any>>,
 *   guardarResumenes: (cambios: Record<string, any>) => Promise<void>,
 *   flags: Record<string, unknown>,
 *   nowMs: number,
 * }} deps
 * @returns {Promise<import('./sync-status-core.js').ResultadoSync>}
 */
export async function actualizarResumenVentas(deps) {
  if (deps.flags.resumen_ventas_disabled === true) return { ok: false, error: 'apagada a mano' };
  const m = mesArgentina(deps.nowMs);
  const revisadoEn = new Date(deps.nowMs).toISOString();
  const [fila] = await deps.consultar(SQL_CAMBIOS);
  const facturasHasta = num(fila?.facturas);
  const notasHasta = num(fila?.notas);
  const estado = (await deps.leerEstado()) || {};
  const otroMes = estado.mes !== clave(m);
  const hayNotas = otroMes || estado.notasHasta !== notasHasta;
  if (!hayNotas && estado.facturasHasta === facturasHasta) {
    await deps.guardarEstado({ revisadoEn });
    return { ok: true, detalle: 'sin cambios' };
  }

  const [lineas, notas, guardados] = await Promise.all([
    deps.consultar(sqlLineasDelMes(m)),
    hayNotas ? deps.consultar(sqlNotasDelMes(m)) : null,
    deps.leerResumenes(m),
  ]);
  if (!lineas.length && Object.values(guardados).some((g) => num(g.importeLineasArsNeto) !== 0))
    return { ok: false, error: 'la consulta de ventas del mes volvió vacía' };

  const notasDe = new Map((notas || []).map((n) => [n.vendedor, n]));
  /** @type {Record<string, any>} */
  const nuevos = {};
  for (const l of lineas) {
    nuevos[idResumen(l.vendedor, m)] = {
      vendorKey: l.vendedor,
      ...m,
      importeLineasArsNeto: num(l.importe),
      unidadesNeto: num(l.unidades),
      porFamilia: {
        REEL: par(l.reel_neto, l.reel_uds),
        CANAS: par(l.canas_neto, l.canas_uds),
        LINEAS: par(l.lineas_neto, l.lineas_uds),
      },
      ...(notas && {
        ncsArs: num(notasDe.get(l.vendedor)?.ncs_ars),
        ncsCount: num(notasDe.get(l.vendedor)?.ncs),
      }),
    };
  }
  for (const [id, g] of Object.entries(guardados))
    if (!nuevos[id]) nuevos[id] = enCero(String(g.vendorKey ?? ''), m);

  const cambios = Object.fromEntries(
    Object.entries(nuevos).filter(([id, n]) => !igual(n, guardados[id]))
  );
  const cuantos = Object.keys(cambios).length;
  if (cuantos) await deps.guardarResumenes(cambios);
  await deps.guardarEstado({ facturasHasta, notasHasta, mes: clave(m), revisadoEn });
  return { ok: true, detalle: `${cuantos} vendedores actualizados` };
}
