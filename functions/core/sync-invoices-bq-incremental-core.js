// @ts-check
/**
 * Sync incremental de facturas y notas de crédito SAP → BigQuery.
 *
 * Por qué existe: el workflow GHA `sync-sap-to-bigquery.yml` recarga TODO
 * (12 meses de 15+ entidades) y tarda ~60 min por corrida. Con el cron de
 * GitHub que saltea corridas, en la práctica la facturación llegaba a
 * BigQuery cada 6-10 h (medido 20-26/11/2026). Esta CF corre con Cloud
 * Scheduler (confiable, mismo patrón que syncSapCatalogStockCF §60/§65) y
 * trae solo los documentos que SAP tocó desde ayer.
 *
 * Qué hace por corrida:
 *   1. Lee de SL /Invoices y /CreditNotes con
 *      `UpdateDate ge <ayer ART> and DocDate ge <ventana del full sync>`.
 *   2. Aplana cada doc con `flattenSapDoc` (espejo de `flatten_doc` de
 *      scripts/sync_sap_to_bigquery.py — mismas columnas).
 *   3. Carga las filas a una tabla staging (WRITE_TRUNCATE, schema = el de
 *      la tabla destino) y en una transacción BigQuery borra esos doc_entry
 *      del destino e inserta las filas nuevas.
 *
 * Por qué DELETE+INSERT y no MERGE: un MERGE con UPDATE SET de todas las
 * columnas factura la lectura de la tabla entera (~420 MB por corrida, sobre
 * todo lines_json). El INSERT solo lee la staging.
 *
 * El DELETE también factura la tabla entera si no puede saltear bloques: en
 * una tabla sin partición, BigQuery cobra todas las columnas (medido: ~409 MiB
 * por borrado). Por eso borra con la lista de documentos y el rango de
 * fechas como parámetros: con la tabla particionada por mes de doc_date y
 * agrupada por doc_entry (bigquery/mejoras-velocidad/02_particionar_facturas.sql)
 * lee solo esas particiones y bloques. El rango suma las fechas que ya tiene
 * la tabla para esos documentos, así un cambio de fecha en SAP no deja una
 * fila vieja. Interruptor: feature_flags.invoices_bq_borrado_rango_disabled.
 *
 * Convivencia con el full sync: el Python sigue haciendo WRITE_TRUNCATE de
 * las mismas tablas. Si pisa una fila que esta CF acababa de traer, la
 * próxima corrida (ventana desde ayer) la vuelve a traer. Se autocorrige.
 * Si el truncate choca con la transacción, la corrida falla y la siguiente
 * reintenta.
 *
 * Sin reescribir lo que ya está: cada corrida vuelve a ver todo lo tocado
 * desde ayer, pero solo carga los documentos cuyo contenido cambió (`huella`).
 * Si otro proceso tocó la tabla (el full sync), o cada REPASO_MS por las
 * dudas, se vuelve a cargar el delta entero.
 *
 * No borra nunca documentos que no vinieron en el delta. Las anulaciones en
 * SAP B1 actualizan UpdateDate del documento anulado, así que entran solas.
 */

import { createHash } from 'node:crypto';

/** Tamaño de página SL (igual que SL_PAGE_SIZE del script Python). */
export const SL_PAGE_SIZE = 500;
/** Ventana del full sync: DEFAULT_HISTORY_MONTHS (12) × 31 días, igual que Python. */
export const HISTORY_DAYS = 12 * 31;
/** Tope de seguridad de documentos por entidad en una corrida incremental. */
export const SAFETY_MAX_DOCS = 5000;
/** Cada cuánto se recarga el delta entero aunque nada haya cambiado. */
export const REPASO_MS = 6 * 3600 * 1000;

/** Mismo $select que `doc_select_invoices` del script Python. */
export const DOC_SELECT_INVOICES = [
  'DocEntry',
  'DocNum',
  'DocDate',
  'DocDueDate',
  'DocumentStatus',
  'Cancelled',
  'CardCode',
  'CardName',
  'DocCurrency',
  'DocTotal',
  'DocTotalFc',
  'DocRate',
  'PaidToDate',
  'DiscountPercent',
  'TotalDiscount',
  'SalesPersonCode',
  'Comments',
  'JournalMemo',
  'PaymentGroupCode',
  'Series',
  'CreationDate',
  'UpdateDate',
  'FolioNumberFrom',
  'FolioNumberTo',
  'FolioPrefixString',
  'DocumentLines',
];

/** Entidades que cubre esta CF. Las tablas son las mismas que usa Python. */
export const ENTITIES = [
  {
    name: 'INVOICES',
    path: '/b1s/v1/Invoices',
    docType: 'INVOICE',
    table: 'sap_invoices_raw',
    stagingTable: 'sap_invoices_delta_stage',
  },
  {
    name: 'CREDIT_NOTES',
    path: '/b1s/v1/CreditNotes',
    docType: 'CREDIT_NOTE',
    table: 'sap_credit_notes_raw',
    stagingTable: 'sap_credit_notes_delta_stage',
  },
];

/**
 * Espejo de `flatten_doc` (scripts/sync_sap_to_bigquery.py). Mantener las
 * mismas claves: el test de paridad compara contra el source Python.
 * @param {any} doc
 * @param {string} docType
 * @param {string} syncTs ISO
 */
export function flattenSapDoc(doc, docType, syncTs) {
  const lines = (doc && doc.DocumentLines) || [];
  const g = (/** @type {string} */ k) => (doc && doc[k] !== undefined ? doc[k] : null);
  return {
    doc_type: docType,
    doc_entry: g('DocEntry'),
    doc_num: g('DocNum'),
    doc_date: g('DocDate'),
    doc_due_date: g('DocDueDate'),
    document_status: g('DocumentStatus'),
    cancelled: g('Cancelled'),
    card_code: g('CardCode'),
    card_name: g('CardName'),
    doc_currency: g('DocCurrency'),
    doc_total: g('DocTotal'),
    doc_total_fc: g('DocTotalFc'),
    doc_rate: g('DocRate'),
    discount_percent: g('DiscountPercent'),
    total_discount: g('TotalDiscount'),
    paid_to_date: g('PaidToDate'),
    sales_person_code: g('SalesPersonCode'),
    comments: g('Comments'),
    jrnl_memo: g('JournalMemo'),
    payment_group_code: g('PaymentGroupCode'),
    series: g('Series'),
    create_date: g('CreationDate'),
    update_date: g('UpdateDate'),
    fol_num_from: g('FolioNumberFrom'),
    fol_num_to: g('FolioNumberTo'),
    folio_pref: g('FolioPrefixString'),
    lines_count: lines.length,
    lines_json: lines.length ? JSON.stringify(lines) : null,
    _sync_timestamp: syncTs,
  };
}

/**
 * Fecha YYYY-MM-DD en hora Argentina (UTC-3, sin horario de verano).
 * @param {number} ms
 */
export function artDateString(ms) {
  return new Date(ms - 3 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * Filtro OData del delta: tocados desde ayer (ART) y dentro de la ventana
 * del full sync (para no meter documentos que el full sync no tiene).
 * @param {number} nowMs
 */
export function buildDeltaFilter(nowMs) {
  const since = artDateString(nowMs - 24 * 3600 * 1000);
  // Python: datetime.now(utc) - timedelta(days=12*31), formato %Y-%m-%d (UTC).
  const docSince = new Date(nowMs - HISTORY_DAYS * 24 * 3600 * 1000).toISOString().slice(0, 10);
  return { since, docSince, filter: `UpdateDate ge '${since}' and DocDate ge '${docSince}'` };
}

/**
 * Normaliza un @odata.nextLink a path /b1s/v1/... (mismo criterio que
 * sync-sap-catalog-stock-core).
 * @param {string} nextLink
 */
export function nextLinkToPath(nextLink) {
  if (nextLink.startsWith('http')) {
    const idx = nextLink.indexOf('/b1s/v1/');
    return idx >= 0 ? nextLink.slice(idx) : nextLink;
  }
  if (nextLink.startsWith('/')) return nextLink;
  return `/b1s/v1/${nextLink}`;
}

/**
 * Trae todos los documentos del delta paginando por nextLink.
 * @param {{url: string, fetch?: typeof fetch}} cfg
 * @param {string} cookie valor de B1SESSION
 * @param {string} entityPath
 * @param {string} filter
 */
export async function fetchDeltaDocs(cfg, cookie, entityPath, filter) {
  const fetchFn = cfg.fetch || globalThis.fetch;
  let path =
    `${entityPath}?$filter=${encodeURIComponent(filter)}` +
    `&$select=${DOC_SELECT_INVOICES.join(',')}`;
  /** @type {any[]} */
  const docs = [];
  let pages = 0;
  while (path) {
    const r = await fetchFn(`${cfg.url}${path}`, {
      headers: { Cookie: `B1SESSION=${cookie}`, Prefer: `odata.maxpagesize=${SL_PAGE_SIZE}` },
    });
    if (!r.ok) {
      const text = await r.text().catch(() => '');
      throw new Error(`${entityPath} pagina ${pages} HTTP ${r.status}: ${text.slice(0, 200)}`);
    }
    const data = await r.json();
    docs.push(...((data && data.value) || []));
    pages++;
    const nextLink = data['@odata.nextLink'] || data['odata.nextLink'] || null;
    if (!nextLink) break;
    if (docs.length > SAFETY_MAX_DOCS) {
      throw new Error(
        `${entityPath}: mas de ${SAFETY_MAX_DOCS} docs en el delta, corto (revisar filtro)`
      );
    }
    path = nextLinkToPath(nextLink);
  }
  return { docs, pages };
}

/**
 * Deja una fila por doc_entry (la última gana) y descarta filas sin doc_entry.
 * @param {Array<Record<string, any>>} rows
 */
export function dedupeByDocEntry(rows) {
  const map = new Map();
  for (const r of rows) {
    if (r && r.doc_entry !== null && r.doc_entry !== undefined) map.set(r.doc_entry, r);
  }
  return [...map.values()];
}

/**
 * Huella del contenido de una fila, sin la marca de hora de la corrida.
 * @param {Record<string, any>} row
 */
export function huella(row) {
  const { _sync_timestamp, ...resto } = row;
  return createHash('sha1').update(JSON.stringify(resto)).digest('hex').slice(0, 16);
}

/** Fecha 'AAAA-MM-DD' de lo que devuelve BigQuery (string u objeto {value}). */
const fechaBq = (/** @type {any} */ v) => {
  const x = v && typeof v === 'object' ? v.value : v;
  return typeof x === 'string' && /^\d{4}-\d{2}-\d{2}/.test(x) ? x.slice(0, 10) : null;
};

/**
 * Parámetros del borrado: ids del lote y el rango de fechas que cubre tanto
 * las fechas nuevas como las que la tabla tiene hoy para esos documentos.
 * null si alguna fila viene sin fecha (se usa el borrado de antes).
 * @param {BqAdapter} bq @param {string} target @param {Record<string, any>[]} filas
 */
export async function rangoDeBorrado(bq, target, filas) {
  const ids = filas.map((r) => Number(r.doc_entry));
  const fechas = filas.map((r) => fechaBq(r.doc_date));
  if (fechas.some((f) => !f)) return null;
  const previas = await bq.query(
    `SELECT MIN(doc_date) AS desde, MAX(doc_date) AS hasta FROM \`${target}\` WHERE doc_entry IN UNNEST(@ids)`,
    { ids }
  );
  const p = Array.isArray(previas) && previas[0] ? previas[0] : {};
  const todas = [...fechas, fechaBq(p.desde), fechaBq(p.hasta)].filter(Boolean).sort();
  return { ids, desde: todas[0], hasta: todas[todas.length - 1] };
}

/**
 * Parámetros para createQueryJob del cliente de BigQuery. Las fechas van con
 * BigQuery.date(): como texto con tipo DATE, @google-cloud/bigquery 9.x las
 * manda vacías (NULL) y el borrado por rango no borra nada (21/12/2026).
 * @param {any} BigQuery la clase del cliente (para BigQuery.date)
 * @param {Record<string, any> | undefined} params ids (INT64[]), desde/hasta ('AAAA-MM-DD')
 * @returns {{params?: Record<string, any>, types?: Record<string, any>}}
 */
export function parametrosBorrado(BigQuery, params) {
  if (!params) return {};
  /** @type {Record<string, any>} */
  const tipos = { ids: ['INT64'], desde: 'DATE', hasta: 'DATE' };
  /** @type {Record<string, any>} */
  const valores = { ...params };
  for (const k of ['desde', 'hasta']) {
    if (typeof valores[k] === 'string') valores[k] = BigQuery.date(valores[k]);
  }
  return {
    params: valores,
    types: Object.fromEntries(Object.keys(params).map((k) => [k, tipos[k]])),
  };
}

/**
 * Arma el script SQL transaccional DELETE + INSERT.
 * @param {string} target `proyecto.dataset.tabla`
 * @param {string} staging `proyecto.dataset.tabla_stage`
 * @param {string[]} columns columnas del schema destino
 * @param {{ porRango?: boolean }} [opts] porRango: borrar con @ids/@desde/@hasta
 */
export function buildUpsertSql(target, staging, columns, { porRango = true } = {}) {
  const cols = columns.map((c) => `\`${c}\``).join(', ');
  const borrado = porRango
    ? `DELETE FROM \`${target}\` WHERE doc_entry IN UNNEST(@ids) AND doc_date BETWEEN @desde AND @hasta;`
    : `DELETE FROM \`${target}\` WHERE doc_entry IN (SELECT doc_entry FROM \`${staging}\`);`;
  return [
    'BEGIN TRANSACTION;',
    borrado,
    `INSERT INTO \`${target}\` (${cols}) SELECT ${cols} FROM \`${staging}\`;`,
    'COMMIT TRANSACTION;',
  ].join('\n');
}

/**
 * @typedef {Object} BqAdapter
 * @property {(table: string) => Promise<Array<{name: string, type: string, mode?: string}>>} getSchema
 * @property {(table: string) => Promise<string>} [getVersion] cambia cada vez que alguien escribe la tabla
 * @property {(table: string, schema: any[], rows: any[]) => Promise<void>} loadTruncate
 * @property {(sql: string, params?: Record<string, any>) => Promise<any[]|void>} query
 *
 * @typedef {{version: string, repasoMs: number, huellas: Record<string, string>}} MemoriaEntidad
 *
 * @typedef {Object} SyncInvoicesDeps
 * @property {Record<string, MemoriaEntidad>} [memoria] lo que devolvió la corrida anterior
 * @property {{url: string, companyDB: string, userName: string, password: string, fetch?: typeof fetch}} sapConfig
 * @property {(cfg: any) => Promise<{cookie: string}>} acquireSession
 * @property {(session: any, ok?: boolean) => void} releaseSession
 * @property {BqAdapter} bq
 * @property {string} [bqProject]
 * @property {string} [bqDataset]
 * @property {() => number} [now]
 * @property {(msg: string, extra?: Record<string, unknown>) => void} [log]
 * @property {boolean} [dryRun]
 * @property {boolean} [borradoPorRango] false = borrado de antes (interruptor)
 */

/**
 * @param {SyncInvoicesDeps} deps
 */
export async function syncInvoicesBqIncrementalCore(deps) {
  const log = deps.log || (() => {});
  const nowMs = deps.now ? deps.now() : Date.now();
  const project = deps.bqProject || 'app-vendedores-shimano';
  const dataset = deps.bqDataset || 'shimano_app';
  const syncTs = new Date(nowMs).toISOString();
  const { since, docSince, filter } = buildDeltaFilter(nowMs);
  const startedAt = Date.now();
  /** @type {Record<string, any>} */
  const perEntity = {};
  /** @type {string[]} */
  const errors = [];
  /** @type {Record<string, MemoriaEntidad>} */
  const memoria = { ...(deps.memoria || {}) };

  const session = await deps.acquireSession(deps.sapConfig);
  let sessionOk = true;
  try {
    for (const ent of ENTITIES) {
      try {
        const { docs, pages } = await fetchDeltaDocs(
          deps.sapConfig,
          session.cookie,
          ent.path,
          filter
        );
        const todas = dedupeByDocEntry(docs.map((d) => flattenSapDoc(d, ent.docType, syncTs)));
        perEntity[ent.name] = { fetched: docs.length, rows: todas.length, pages, merged: 0 };
        if (todas.length === 0) continue;
        const huellas = Object.fromEntries(todas.map((r) => [String(r.doc_entry), huella(r)]));
        const previa = memoria[ent.name];
        const version = deps.bq.getVersion ? await deps.bq.getVersion(ent.table) : '';
        const vale =
          !!previa &&
          version !== '' &&
          previa.version === version &&
          nowMs - previa.repasoMs < REPASO_MS;
        const rows = vale
          ? todas.filter((r) => previa.huellas[r.doc_entry] !== huellas[r.doc_entry])
          : todas;
        if (rows.length === 0) continue;
        if (deps.dryRun) {
          log(`[${ent.name}] dry-run: ${rows.length} filas NO escritas`);
          continue;
        }
        const target = `${project}.${dataset}.${ent.table}`;
        const staging = `${project}.${dataset}.${ent.stagingTable}`;
        const schema = await deps.bq.getSchema(ent.table);
        const columns = schema.map((f) => f.name);
        const known = new Set(columns);
        const unknown = Object.keys(rows[0]).filter((k) => !known.has(k));
        if (unknown.length) {
          // Columna nueva que el destino todavía no tiene (la agrega el full
          // sync con autodetect). No la escribimos; avisamos.
          log(`[${ent.name}] columnas sin destino, se omiten: ${unknown.join(', ')}`);
        }
        const cleanRows = rows.map((r) => {
          /** @type {Record<string, any>} */
          const o = {};
          for (const c of columns) o[c] = r[c] === undefined ? null : r[c];
          return o;
        });
        await deps.bq.loadTruncate(ent.stagingTable, schema, cleanRows);
        const rango =
          deps.borradoPorRango === false ? null : await rangoDeBorrado(deps.bq, target, cleanRows);
        if (rango) await deps.bq.query(buildUpsertSql(target, staging, columns), rango);
        else await deps.bq.query(buildUpsertSql(target, staging, columns, { porRango: false }));
        perEntity[ent.name].merged = cleanRows.length;
        if (deps.bq.getVersion) {
          memoria[ent.name] = {
            version: await deps.bq.getVersion(ent.table),
            repasoMs: vale ? previa.repasoMs : nowMs,
            huellas,
          };
        }
        log(`[${ent.name}] ${cleanRows.length} filas actualizadas en ${ent.table}`);
      } catch (e) {
        // No se sabe qué quedó escrito: la próxima corrida recarga todo.
        delete memoria[ent.name];
        const msg = `${ent.name}: ${(e && /** @type {any} */ (e).message) || e}`;
        errors.push(msg);
        log(`[${ent.name}] error`, { error: msg });
        if (/HTTP 401/.test(msg)) sessionOk = false;
      }
    }
  } finally {
    deps.releaseSession(session, sessionOk);
  }

  return {
    ok: errors.length === 0,
    since,
    docSince,
    perEntity,
    errors,
    memoria,
    durationMs: Date.now() - startedAt,
    dryRun: !!deps.dryRun,
  };
}
