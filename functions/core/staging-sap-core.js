// @ts-check
/**
 * Etapa 2 de la normalización de BigQuery: una tabla por tipo de documento de
 * SAP con las líneas ya abiertas (shimano_stg.sap_*_lineas). Una fila por
 * línea, sin repetidos por doc_entry, sin reglas de negocio.
 *
 * Las tablas crudas las escriben dos procesos: la carga de facturas cada 5
 * minutos y el sync de SAP (novedades 4 veces por día y completa a la noche).
 * Los dos dejan `_sync_timestamp` nuevo en cada documento que escriben. En vez
 * de tocar esos procesos, en cada corrida:
 *   1. mira la fecha de modificación de las tablas crudas (no lee datos): si
 *      ninguna cambió, termina;
 *   2. en las que cambiaron, compara documento por documento `_sync_timestamp`
 *      y cantidad de líneas (solo columnas chicas);
 *   3. borra e inserta en una transacción los documentos que difieren. Si son
 *      más de MAX_DOCS, que es lo que pasa después de la carga completa, rearma
 *      la tabla entera.
 * A las 23 compara todas las tablas aunque no figuren cambios.
 *
 * Corre dentro de stagingAppBqCF, después de las colecciones de la app.
 * Interruptor: app_config/feature_flags.staging_sap_disabled = true.
 */
import { horaArgentina } from './vigentes-bq-core.js';

const PROYECTO = 'app-vendedores-shimano';
const HORA_CONTROL = 23;
/** Con más documentos distintos que estos conviene rearmar la tabla. */
export const MAX_DOCS = 1000;

/**
 * `porFecha`: la tabla cruda está particionada por doc_date; se filtra también
 * por fecha para leer solo esas particiones.
 * `sinFolio`: la tabla cruda no tiene las columnas de folio.
 * @typedef {{nombre: string, cruda: string, tabla: string, porFecha?: boolean, sinFolio?: boolean}} Documento
 */

/**
 * Documentos con staging. Las ofertas no van (regla 9 de REGLAS.md).
 * @type {Documento[]}
 */
export const DOCUMENTOS = [
  {
    nombre: 'facturas',
    cruda: 'sap_invoices_raw',
    tabla: 'sap_facturas_lineas',
    porFecha: true,
  },
  {
    nombre: 'notas de crédito',
    cruda: 'sap_credit_notes_raw',
    tabla: 'sap_notas_credito_lineas',
    porFecha: true,
  },
  {
    nombre: 'órdenes de venta',
    cruda: 'sap_orders_raw',
    tabla: 'sap_ordenes_lineas',
  },
  {
    nombre: 'entregas',
    cruda: 'sap_deliveries_raw',
    tabla: 'sap_entregas_lineas',
  },
  {
    nombre: 'devoluciones',
    cruda: 'sap_returns_raw',
    tabla: 'sap_devoluciones_lineas',
  },
  {
    nombre: 'órdenes de compra',
    cruda: 'sap_purchase_orders_raw',
    tabla: 'sap_compras_lineas',
  },
  {
    nombre: 'recepciones de compra',
    cruda: 'sap_purchase_delivery_notes_raw',
    tabla: 'sap_recepciones_lineas',
    sinFolio: true,
  },
  {
    nombre: 'entradas de stock',
    cruda: 'sap_inventory_gen_entries_raw',
    tabla: 'sap_entradas_lineas',
  },
  {
    nombre: 'transferencias de stock',
    cruda: 'sap_inventory_transfers_raw',
    tabla: 'sap_transferencias_lineas',
  },
];

/**
 * Columnas de cabecera. Van con tipo explícito porque la carga completa detecta
 * los tipos sola: una columna toda vacía llega como STRING.
 */
const CABECERA = [
  ['doc_type', 'STRING'],
  ['doc_entry', 'INT64'],
  ['doc_num', 'INT64'],
  ['doc_date', 'DATE'],
  ['doc_due_date', 'DATE'],
  ['document_status', 'STRING'],
  ['cancelled', 'STRING'],
  ['card_code', 'STRING'],
  ['card_name', 'STRING'],
  ['doc_currency', 'STRING'],
  ['doc_rate', 'FLOAT64'],
  ['doc_total', 'FLOAT64'],
  ['doc_total_fc', 'FLOAT64'],
  ['discount_percent', 'FLOAT64'],
  ['total_discount', 'FLOAT64'],
  ['paid_to_date', 'FLOAT64'],
  ['sales_person_code', 'INT64'],
  ['payment_group_code', 'INT64'],
  ['series', 'INT64'],
  ['fol_num_from', 'INT64'],
  ['fol_num_to', 'INT64'],
  ['folio_pref', 'STRING'],
  ['comments', 'STRING'],
  ['jrnl_memo', 'STRING'],
  ['create_date', 'DATE'],
  ['update_date', 'DATE'],
  ['lines_count', 'INT64'],
  ['_sync_timestamp', 'TIMESTAMP'],
];
const FOLIO = ['fol_num_from', 'fol_num_to', 'folio_pref'];

/** Campos de la línea que usan hoy las vistas o las funciones: [columna, campo de SAP, tipo]. */
const LINEA = [
  ['line_num', 'LineNum', 'INT64'],
  ['item_code', 'ItemCode', 'STRING'],
  ['item_description', 'ItemDescription', 'STRING'],
  ['quantity', 'Quantity', 'FLOAT64'],
  ['inventory_quantity', 'InventoryQuantity', 'FLOAT64'],
  ['remaining_open_quantity', 'RemainingOpenQuantity', 'FLOAT64'],
  ['price', 'Price', 'FLOAT64'],
  ['line_currency', 'Currency', 'STRING'],
  ['line_discount_percent', 'DiscountPercent', 'FLOAT64'],
  ['line_total', 'LineTotal', 'FLOAT64'],
  ['open_amount', 'OpenAmount', 'FLOAT64'],
  ['gross_buy_price', 'GrossBuyPrice', 'FLOAT64'],
  ['price_source', 'PriceSource', 'STRING'],
  ['cogs_costing_code3', 'COGSCostingCode3', 'STRING'],
  ['warehouse_code', 'WarehouseCode', 'STRING'],
  ['from_warehouse_code', 'FromWarehouseCode', 'STRING'],
  ['line_status', 'LineStatus', 'STRING'],
  ['base_type', 'BaseType', 'INT64'],
  ['base_entry', 'BaseEntry', 'INT64'],
  ['base_line', 'BaseLine', 'INT64'],
  ['ship_date', 'ShipDate', 'DATE'],
  ['u_req_date', 'U_reqDate', 'DATE'],
  ['u_pos_date', 'U_posDate', 'DATE'],
  ['u_pro_date', 'U_proDate', 'DATE'],
];

const COLUMNAS = [...CABECERA.map(([c]) => c), ...LINEA.map(([c]) => c), '_loaded_at'];

const cruda = (/** @type {Documento} */ d) => `\`${PROYECTO}.shimano_app.${d.cruda}\``;
const tabla = (/** @type {Documento} */ d) => `\`${PROYECTO}.shimano_stg.${d.tabla}\``;

/** @param {Documento} d @param {string} [filtro] */
function selectLineas(d, filtro = 'TRUE') {
  const cabecera = CABECERA.map(([c, tipo]) =>
    d.sinFolio && FOLIO.includes(c)
      ? `  CAST(NULL AS ${tipo}) AS ${c}`
      : `  SAFE_CAST(d.${c} AS ${tipo}) AS ${c}`
  );
  const linea = LINEA.map(([c, campo, tipo]) =>
    tipo === 'STRING'
      ? `  JSON_VALUE(l, '$.${campo}') AS ${c}`
      : `  SAFE_CAST(JSON_VALUE(l, '$.${campo}') AS ${tipo}) AS ${c}`
  );
  return `SELECT
${[...cabecera, ...linea].join(',\n')},
  CURRENT_TIMESTAMP() AS _loaded_at
FROM (
  SELECT * FROM ${cruda(d)}
  WHERE ${filtro}
  QUALIFY ROW_NUMBER() OVER (PARTITION BY doc_entry ORDER BY _sync_timestamp DESC) = 1
) d, UNNEST(JSON_QUERY_ARRAY(d.lines_json)) AS l`;
}

/** @param {Documento} d */
export function sqlRearmar(d) {
  return `CREATE OR REPLACE TABLE ${tabla(d)}
CLUSTER BY doc_entry
OPTIONS (description = 'Staging: ${d.nombre} de SAP, una fila por línea (clave: doc_entry, line_num), sin documentos repetidos. Incluye los anulados (columna cancelled). Sin reglas de negocio. La escribe stagingAppBqCF desde ${d.cruda}.')
AS ${selectLineas(d)}`;
}

/** Fecha de modificación de cada tabla cruda. No lee datos: no se cobra. @param {Documento[]} docs */
export function sqlModificadas(docs) {
  return `SELECT table_id, last_modified_time AS ms FROM \`${PROYECTO}.shimano_app.__TABLES__\`
WHERE table_id IN (${docs.map((d) => `'${d.cruda}'`).join(', ')})`;
}

/**
 * Documentos que no coinciden entre la tabla cruda y el staging: nuevos,
 * modificados o borrados. No cuenta los que no tienen líneas.
 * @param {Documento} d
 */
export function sqlDiferencias(d) {
  return `SELECT COUNT(*) AS n, ARRAY_AGG(doc_entry LIMIT ${MAX_DOCS}) AS ids,
  CAST(MIN(r.desde) AS STRING) AS desde, CAST(MAX(r.hasta) AS STRING) AS hasta,
  COUNTIF(r.sin_fecha) AS sin_fecha
FROM (
  SELECT doc_entry, MAX(_sync_timestamp) AS ts, MAX_BY(lines_count, _sync_timestamp) AS lineas,
    MIN(doc_date) AS desde, MAX(doc_date) AS hasta, LOGICAL_OR(doc_date IS NULL) AS sin_fecha
  FROM ${cruda(d)}
  WHERE lines_count > 0
  GROUP BY doc_entry
) r
FULL OUTER JOIN (
  SELECT doc_entry, MAX(_sync_timestamp) AS ts, COUNT(*) AS lineas
  FROM ${tabla(d)}
  GROUP BY doc_entry
) s USING (doc_entry)
WHERE r.ts IS DISTINCT FROM s.ts OR r.lineas IS DISTINCT FROM s.lineas`;
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Los números y fechas van escritos en el SQL, ya validados, y no como
 * parámetros: @google-cloud/bigquery 9.x manda vacías las fechas pasadas como
 * texto y el borrado no borra nada (error 1 de la etapa 0).
 * @param {Documento} d
 * @param {{ids: Array<number | string>, desde?: string | null, hasta?: string | null, sinFecha?: boolean}} dif
 */
export function sqlReemplazar(d, dif) {
  const ids = dif.ids.map(Number);
  if (!ids.length || !ids.every(Number.isSafeInteger)) throw new Error('doc_entry inválido');
  const lista = `doc_entry IN (${ids.join(', ')})`;
  const { desde, hasta } = dif;
  const conFecha =
    d.porFecha && !dif.sinFecha && FECHA.test(desde || '') && FECHA.test(hasta || '');
  const filtro = conFecha
    ? `${lista} AND doc_date BETWEEN DATE '${desde}' AND DATE '${hasta}'`
    : lista;
  return `BEGIN TRANSACTION;
DELETE FROM ${tabla(d)} WHERE ${lista};
INSERT INTO ${tabla(d)} (${COLUMNAS.join(', ')})
${selectLineas(d, filtro)};
COMMIT TRANSACTION;`;
}

/**
 * @typedef {Record<string, {modificada?: string, revisada?: string}>} Estado
 *   por tabla cruda: su fecha de modificación al leerla (ms) y cuándo se revisó.
 *
 * @param {{
 *   consultar: (sql: string) => Promise<any[]>,
 *   leerEstado: () => Promise<Estado | undefined>,
 *   guardarEstado: (e: Estado) => Promise<void>,
 *   flags: Record<string, unknown>,
 *   nowMs: number,
 *   documentos?: Documento[],
 * }} deps
 * @returns {Promise<import('./sync-status-core.js').ResultadoSync>}
 */
export async function refrescarStagingSap(deps) {
  if (deps.flags.staging_sap_disabled === true) return { ok: false, error: 'SAP apagada a mano' };
  const documentos = deps.documentos || DOCUMENTOS;
  const estado = (await deps.leerEstado()) || {};
  const filas = await deps.consultar(sqlModificadas(documentos));
  const modificada = new Map(filas.map((f) => [f.table_id, String(f.ms)]));
  // Cada tabla es independiente: van en paralelo y una con error no frena a las demás.
  const resultados = await Promise.allSettled(
    documentos.map(async (d) => {
      const version = modificada.get(d.cruda);
      if (!version) throw new Error(`no existe ${d.cruda}`);
      const hecho = await refrescarUna(deps, d, estado[d.cruda], version);
      // Se guarda la versión vista ANTES de leer: si la tabla cambió en el medio, se repasa.
      if (hecho) {
        const revisada = new Date(deps.nowMs).toISOString();
        await deps.guardarEstado({ [d.cruda]: { modificada: version, revisada } });
      }
      return hecho;
    })
  );
  /** @type {string[]} */
  const detalle = [];
  /** @type {string[]} */
  const fallas = [];
  resultados.forEach((r, i) => {
    const { nombre } = documentos[i];
    if (r.status === 'rejected') fallas.push(`${nombre}: ${r.reason?.message || r.reason}`);
    else if (r.value) detalle.push(`${nombre}: ${r.value}`);
  });
  if (fallas.length) return { ok: false, errores: fallas.length, error: fallas.join('; ') };
  return { ok: true, detalle: detalle.join('; ') || 'SAP sin cambios' };
}

/**
 * @param {Parameters<typeof refrescarStagingSap>[0]} deps
 * @param {Documento} d
 * @param {Estado[string] | undefined} previo
 * @param {string} version
 * @returns {Promise<string | null>} null si no había nada para revisar
 */
async function refrescarUna(deps, d, previo, version) {
  if (!previo?.modificada) {
    await deps.consultar(sqlRearmar(d));
    return 'rearmada';
  }
  const primeraDeLas23 =
    horaArgentina(deps.nowMs) === HORA_CONTROL &&
    !(deps.nowMs - Date.parse(previo.revisada || '') < 60 * 60 * 1000);
  if (previo.modificada === version && !primeraDeLas23) return null;
  const [dif] = await deps.consultar(sqlDiferencias(d));
  const n = Number(dif?.n) || 0;
  if (n === 0) return 'sin diferencias';
  if (n > MAX_DOCS) {
    await deps.consultar(sqlRearmar(d));
    return 'rearmada';
  }
  await deps.consultar(
    sqlReemplazar(d, {
      ids: dif.ids,
      desde: dif.desde,
      hasta: dif.hasta,
      sinFecha: Number(dif.sin_fecha) > 0,
    })
  );
  return `${n} documentos`;
}

/**
 * Une el resultado de la app y el de SAP en una sola fila del Panel.
 * @param {import('./sync-status-core.js').ResultadoSync[]} resultados
 * @returns {import('./sync-status-core.js').ResultadoSync}
 */
export function unirResultados(resultados) {
  const malos = resultados.filter((r) => r.ok === false);
  const detalle = resultados
    .map((r) => r.detalle)
    .filter(Boolean)
    .join('; ');
  if (!malos.length) return { ok: true, detalle };
  return {
    ok: false,
    errores: malos.reduce((n, r) => n + (r.errores || 1), 0),
    error: malos.map((r) => r.error).join('; '),
    detalle,
  };
}
