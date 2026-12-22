// @ts-check
/**
 * Mejora de velocidad 1, paso A: tabla `client_applications_vigente` con la
 * versión actual de cada ficha de cliente.
 *
 * v_ventas_lineas leía `client_applications_raw_raw_latest`, la vista de la
 * extensión de Firestore, que recorre todo el historial de cambios (sin
 * particionar) en cada consulta. Ahora lee esta tabla, que se rearma desde esa
 * misma vista solo cuando hubo cambios, y siempre a las 23 por si llegó tarde
 * algún cambio con fecha anterior.
 *
 * Interruptor: app_config/feature_flags.vigentes_bq_disabled = true deja de
 * rearmarla. La vuelta atrás de la vista está en
 * bigquery/mejoras-velocidad/03_vigentes_vuelta_atras.sql.
 */

const DS = 'app-vendedores-shimano.shimano_app';

export const SQL_ULTIMO_CAMBIO = `SELECT MAX(timestamp) AS ultimo FROM \`${DS}.client_applications_raw_raw_changelog\``;

export const SQL_REARMAR = `CREATE OR REPLACE TABLE \`${DS}.client_applications_vigente\`
CLUSTER BY document_id
AS SELECT * FROM \`${DS}.client_applications_raw_raw_latest\``;

/** Hora a la que se rearma aunque no haya cambios. */
const HORA_NOCHE = 23;

/** @param {number} nowMs */
export function horaArgentina(nowMs) {
  return Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Argentina/Buenos_Aires',
      hour: 'numeric',
      hourCycle: 'h23',
    }).format(nowMs)
  );
}

/**
 * @param {{
 *   consultar: (sql: string) => Promise<Array<{ultimo?: string | null}>>,
 *   leerEstado: () => Promise<{fuenteHasta?: string} | undefined>,
 *   guardarEstado: (e: {fuenteHasta: string | null, rearmadaEn: string}) => Promise<void>,
 *   flags: Record<string, unknown>,
 *   nowMs: number,
 * }} deps
 * @returns {Promise<import('./sync-status-core.js').ResultadoSync>}
 */
export async function refrescarVigentes(deps) {
  if (deps.flags.vigentes_bq_disabled === true) return { ok: false, error: 'apagada a mano' };
  const noche = horaArgentina(deps.nowMs) === HORA_NOCHE;
  const [fila] = await deps.consultar(SQL_ULTIMO_CAMBIO);
  const ultimo = fila?.ultimo || null;
  const hasta = (await deps.leerEstado())?.fuenteHasta;
  const sinCambios = Boolean(ultimo && hasta && Date.parse(ultimo) <= Date.parse(hasta));
  if (sinCambios && !noche) return { ok: true, detalle: 'sin cambios' };
  await deps.consultar(SQL_REARMAR);
  await deps.guardarEstado({
    fuenteHasta: ultimo,
    rearmadaEn: new Date(deps.nowMs).toISOString(),
  });
  return { ok: true, detalle: noche ? 'rearmada (noche)' : 'rearmada' };
}
