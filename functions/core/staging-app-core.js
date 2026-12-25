// @ts-check
/**
 * Etapa 2 de la normalización de BigQuery: una tabla por colección de la app
 * con la última versión de cada documento y la marca de borrado (shimano_stg).
 *
 * El historial de la extensión de Firestore no está particionado: filtrarlo por
 * fecha lo lee entero (3,4 GiB en pedidos). APPENDS lee solo las filas
 * agregadas desde un momento, hasta 7 días atrás.
 *
 * En cada corrida:
 *   1. si no hay filas nuevas, termina;
 *   2. si las hay, un MERGE pasa a la tabla la última versión de cada documento.
 * A las 23 compara la tabla con el historial (solo claves y fechas) y, si algo
 * no coincide, la rearma. También la rearma si no hay estado guardado o si es
 * demasiado viejo para APPENDS.
 *
 * Interruptor: app_config/feature_flags.staging_app_disabled = true.
 */
import { horaArgentina } from './vigentes-bq-core.js';

const PROYECTO = 'app-vendedores-shimano';

/**
 * Colecciones con staging. Se suman de a una, después del control de cada una.
 * Las altas no van acá: su staging es la vista app_altas sobre
 * client_applications_vigente, que mantiene refrescarVigentesBqCF.
 */
export const COLECCIONES = [
  { nombre: 'pedidos', historial: 'pedidos_raw_raw_changelog', tabla: 'app_pedidos' },
  { nombre: 'visitas', historial: 'visits_raw_raw_changelog', tabla: 'app_visitas' },
  {
    nombre: 'clientes',
    historial: 'client_master_raw_raw_changelog',
    tabla: 'app_clientes',
    // La extensión escribió mal el document_name de 2 clientes con acentos: por
    // nombre figuran dos veces. El document_id está bien.
    clave: 'document_id',
  },
  { nombre: 'rendiciones', historial: 'rendiciones_raw_raw_changelog', tabla: 'app_rendiciones' },
  { nombre: 'campanias', historial: 'campaigns_raw_raw_changelog', tabla: 'app_campanias' },
];

/** Se vuelve a leer este tramo ya leído: el MERGE no repite ni pisa lo más nuevo. */
export const MARGEN_MS = 10 * 60 * 1000;
/** APPENDS llega a 7 días; se deja un día de aire. */
export const MAX_ATRASO_MS = 6 * 24 * 60 * 60 * 1000;
const HORA_CONTROL = 23;

/**
 * `clave`: columna que identifica al documento; si falta, document_name.
 * @typedef {{nombre: string, historial: string, tabla: string, clave?: string}} Coleccion
 */

const historial = (/** @type {Coleccion} */ c) => `\`${PROYECTO}.shimano_app.${c.historial}\``;
const tabla = (/** @type {Coleccion} */ c) => `\`${PROYECTO}.shimano_stg.${c.tabla}\``;
const clave = (/** @type {Coleccion} */ c) => c.clave || 'document_name';

/** @param {Coleccion} c */
export function sqlRearmar(c) {
  return `CREATE OR REPLACE TABLE ${tabla(c)}
CLUSTER BY document_id
OPTIONS (description = 'Staging: última versión de cada documento de ${c.nombre} (una fila por documento). borrado = TRUE si el documento ya no existe en la app. Sin reglas de negocio. La escribe stagingAppBqCF.')
AS SELECT
  document_name, document_id, timestamp, event_id, operation, data, old_data,
  operation = 'DELETE' AS borrado,
  CURRENT_TIMESTAMP() AS _loaded_at
FROM ${historial(c)}
WHERE TRUE
QUALIFY ROW_NUMBER() OVER (PARTITION BY ${clave(c)} ORDER BY timestamp DESC, event_id DESC) = 1`;
}

/** @param {Coleccion} c @param {number} desdeMs */
const agregado = (c, desdeMs) =>
  `APPENDS(TABLE ${historial(c)}, TIMESTAMP '${new Date(desdeMs).toISOString()}', NULL)`;

/** @param {Coleccion} c @param {number} desdeMs */
export function sqlHayNovedades(c, desdeMs) {
  return `SELECT COUNT(document_name) AS n FROM ${agregado(c, desdeMs)}`;
}

/** @param {Coleccion} c @param {number} desdeMs */
export function sqlNovedades(c, desdeMs) {
  const k = clave(c);
  const otra = k === 'document_id' ? 'document_name' : 'document_id';
  return `MERGE ${tabla(c)} t
USING (
  SELECT document_name, document_id, timestamp, event_id, operation, data, old_data
  FROM ${agregado(c, desdeMs)}
  WHERE TRUE
  QUALIFY ROW_NUMBER() OVER (PARTITION BY ${k} ORDER BY timestamp DESC, event_id DESC) = 1
) s
ON t.${k} = s.${k}
WHEN MATCHED AND s.timestamp > t.timestamp THEN UPDATE SET
  ${otra} = s.${otra}, timestamp = s.timestamp, event_id = s.event_id,
  operation = s.operation, data = s.data, old_data = s.old_data,
  borrado = s.operation = 'DELETE', _loaded_at = CURRENT_TIMESTAMP()
WHEN NOT MATCHED THEN INSERT
  (document_name, document_id, timestamp, event_id, operation, data, old_data, borrado, _loaded_at)
VALUES
  (s.document_name, s.document_id, s.timestamp, s.event_id, s.operation, s.data, s.old_data,
   s.operation = 'DELETE', CURRENT_TIMESTAMP())`;
}

/**
 * Documentos cuya última fecha no coincide entre el historial y la tabla. No
 * cuenta los cambios posteriores a `hastaMs`, que entran en la corrida siguiente.
 * @param {Coleccion} c @param {number} hastaMs
 */
export function sqlControl(c, hastaMs) {
  return `SELECT COUNT(*) AS n
FROM (
  SELECT ${clave(c)}, MAX(timestamp) AS ultimo
  FROM ${historial(c)}
  GROUP BY ${clave(c)}
) h
FULL OUTER JOIN ${tabla(c)} t USING (${clave(c)})
WHERE h.ultimo IS DISTINCT FROM t.timestamp
  AND IFNULL(h.ultimo < TIMESTAMP '${new Date(hastaMs).toISOString()}', TRUE)`;
}

/**
 * @param {{
 *   consultar: (sql: string) => Promise<Array<{n?: number | string}>>,
 *   leerEstado: () => Promise<Record<string, {hasta?: string}> | undefined>,
 *   guardarEstado: (e: Record<string, {hasta: string}>) => Promise<void>,
 *   flags: Record<string, unknown>,
 *   nowMs: number,
 *   colecciones?: Coleccion[],
 * }} deps
 * @returns {Promise<import('./sync-status-core.js').ResultadoSync>}
 */
export async function refrescarStaging(deps) {
  if (deps.flags.staging_app_disabled === true) return { ok: false, error: 'apagada a mano' };
  const estado = (await deps.leerEstado()) || {};
  /** @type {string[]} */
  const detalle = [];
  /** @type {string[]} */
  const fallas = [];
  for (const c of deps.colecciones || COLECCIONES) {
    try {
      detalle.push(`${c.nombre}: ${await refrescarUna(deps, c, estado[c.nombre]?.hasta)}`);
      // La marca es la hora de inicio: lo que entre durante la corrida se lee en la próxima.
      await deps.guardarEstado({ [c.nombre]: { hasta: new Date(deps.nowMs).toISOString() } });
    } catch (e) {
      // Una colección con error no frena a las demás; su marca no avanza.
      fallas.push(`${c.nombre}: ${/** @type {any} */ (e)?.message || e}`);
    }
  }
  if (fallas.length) return { ok: false, errores: fallas.length, error: fallas.join('; ') };
  return { ok: true, detalle: detalle.join('; ') };
}

/**
 * @param {Parameters<typeof refrescarStaging>[0]} deps
 * @param {Coleccion} c
 * @param {string | undefined} hasta
 */
async function refrescarUna(deps, c, hasta) {
  const hastaMs = Date.parse(hasta || '');
  if (!(deps.nowMs - hastaMs < MAX_ATRASO_MS)) {
    await deps.consultar(sqlRearmar(c));
    return 'rearmada';
  }
  const desdeMs = hastaMs - MARGEN_MS;
  const [fila] = await deps.consultar(sqlHayNovedades(c, desdeMs));
  const hay = Number(fila?.n) > 0;
  if (hay) await deps.consultar(sqlNovedades(c, desdeMs));
  // La función corre cada 5 minutos: el control va solo en la primera corrida de las 23.
  const primeraDeLas23 =
    horaArgentina(deps.nowMs) === HORA_CONTROL && horaArgentina(hastaMs) !== HORA_CONTROL;
  if (primeraDeLas23) {
    const [control] = await deps.consultar(sqlControl(c, deps.nowMs - MARGEN_MS));
    if (Number(control?.n) > 0) {
      await deps.consultar(sqlRearmar(c));
      return `rearmada (${control?.n} diferencias en el control)`;
    }
    return 'control sin diferencias';
  }
  return hay ? 'novedades' : 'sin cambios';
}
