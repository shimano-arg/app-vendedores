// @ts-check
/**
 * E2: sync SAP Invoices -> pedidos-app (SHADOW MODE).
 *
 * Objetivo: cuando una Invoice se emite en SAP y su lineage remonta a
 * una SQ que originalmente creo la app (via sap-auto-send-listener),
 * marcar la linea del pedido-app como facturada (qtyInvoiced += qty).
 *
 * Lineage esperado: Invoice.Line.BaseType=17 (SO) -> SO.Line.BaseType=23 (SQ) -> pedidos-app
 * (matcheado por transferidoSAP.docEntry == sqDocEntry).
 *
 * MODOS:
 *   - 'shadow' (default): NO modifica pedidos. Solo escribe log a
 *     sap_sync_log con lo que HUBIERA hecho. Para validacion pre-cutover.
 *   - 'active' (E5 cutover): modifica pedidos.items[].qtyInvoiced +
 *     cierra pedido si todas las lineas estan facturadas.
 *
 * CURSOR:
 *   - Trackea ultimo DocEntry de Invoice procesado en
 *     app_config/sap_sync_state.lastInvoiceDocEntry
 *   - Query: /Invoices?$filter=DocEntry gt cursor&$orderby=DocEntry&$top=100
 *
 * RECHECK:
 *   - El cursor lee cada Invoice una sola vez. Las que no se pudieron resolver
 *     quedan en app_config/sap_sync_state.recheckInvoiceDocEntries y se vuelven
 *     a leer, una por una, en las corridas siguientes.
 *
 * Testeable con mocks de fetch + fbDb (Firestore).
 */

import { sapGet, sapLogin, sapLogout } from './sap-sl-client.js';

const BASE_TYPE_ORDER = 17; // Sales Order (Invoice -> SO)
const BASE_TYPE_QUOTATION = 23; // Sales Quotation (SO -> SQ)
const DEFAULT_BATCH_SIZE = 100;
const SYNC_STATE_DOC = 'app_config/sap_sync_state';
const RECHECK_BATCH = 40;

function deleteOrNull(/** @type {any} */ deps) {
  return deps.FieldValue && typeof deps.FieldValue.delete === 'function'
    ? deps.FieldValue.delete()
    : null;
}

function isAutomaticManualClosure(/** @type {any} */ data) {
  const t = data && data.transferidoSAP ? data.transferidoSAP : {};
  return (
    data &&
    data.closedReason === 'sap_manual_close' &&
    data.closedBy === 'cf-auto/syncSapQuotationClosures' &&
    t.closedManuallyInSap === true
  );
}

function appendClosureRepairHistory(
  /** @type {any} */ data,
  /** @type {any} */ match,
  /** @type {string} */ nowIso
) {
  const t = data && data.transferidoSAP ? data.transferidoSAP : {};
  const history = Array.isArray(t.sapClosureHistory) ? [...t.sapClosureHistory] : [];
  history.push({
    closedAt: data.closedAt || null,
    closedReason: data.closedReason || null,
    closedBy: data.closedBy || null,
    repairedAt: nowIso,
    repairReason: 'linked_sap_invoice',
    evidence: {
      sqDocEntry: match.sqDocEntry,
      soDocEntry: match.soDocEntry,
      invoiceDocEntry: match.invoiceDocEntry,
      invoiceDocNum: match.invoiceDocNum,
    },
  });
  return history;
}

/**
 * @typedef {Object} InvoiceSyncDeps
 * @property {(url: string, init?: RequestInit) => Promise<Response>} fetch
 * @property {{ url: string, companyDB: string, userName: string, password: string }} sapConfig
 * @property {any} fbDb Firestore Admin instance.
 * @property {any} [FieldValue] firestore.FieldValue (para limpiar cierres automáticos falsos).
 * @property {(msg: string, extra?: Record<string, unknown>) => void} [log]
 * @property {number} [batchSize] Cuantas Invoices por corrida (default 100).
 * @property {{cookie: string}} [session] Sesión ya abierta; la cierra quien la abrió.
 * @property {boolean} [omitirRelectura] No releer las pendientes (consulta rápida).
 *
 * @typedef {Object} SyncMatch
 * @property {number} invoiceDocEntry
 * @property {number|string} invoiceDocNum
 * @property {string} invoiceDocDate
 * @property {string} cardCode
 * @property {number} sqDocEntry
 * @property {number|null} soDocEntry
 * @property {string} pedidoAppId
 * @property {Array<{itemCode: string, qty: number, lineNum: number}>} lines
 * @property {boolean} [recheck] Invoice releída después de que pasó el cursor.
 *
 * @typedef {Object} SyncOrphan
 * @property {number} invoiceDocEntry
 * @property {number|string} invoiceDocNum
 * @property {'no_lineage_to_sq'|'no_pedido_match'|'multi_pedido_match'|'so_fetch_failed'} reason
 * @property {string} [detail]
 *
 * @typedef {Object} SyncResult
 * @property {number} cursorBefore
 * @property {number} cursorAfter
 * @property {number} invoicesRead
 * @property {SyncMatch[]} matches
 * @property {SyncOrphan[]} orphans
 * @property {string[]} errors
 * @property {'shadow'|'active'} mode
 */

/**
 * Lee el cursor actual de Firestore (app_config/sap_sync_state).
 * @param {InvoiceSyncDeps} deps
 * @returns {Promise<number>}
 */
async function readCursor(deps) {
  const doc = await deps.fbDb.doc(SYNC_STATE_DOC).get();
  if (!doc.exists) return 0;
  const data = doc.data() || {};
  return Number(data.lastInvoiceDocEntry || 0);
}

/**
 * Escribe el cursor + timestamp del ultimo run.
 * @param {InvoiceSyncDeps} deps
 * @param {number} cursor
 * @param {'shadow'|'active'} mode
 */
async function writeCursor(deps, cursor, mode) {
  await deps.fbDb.doc(SYNC_STATE_DOC).set(
    {
      lastInvoiceDocEntry: cursor,
      lastRunAt: new Date().toISOString(),
      mode,
    },
    { merge: true }
  );
}

/**
 * Lee el modo actual del sync desde Firestore. Default 'shadow' si no existe.
 * @param {InvoiceSyncDeps} deps
 * @returns {Promise<'shadow'|'active'>}
 */
export async function readSyncMode(deps) {
  const doc = await deps.fbDb.doc(SYNC_STATE_DOC).get();
  if (!doc.exists) return 'shadow';
  const data = doc.data() || {};
  return data.mode === 'active' ? 'active' : 'shadow';
}

/**
 * Query SAP: /Invoices?$filter=DocEntry gt cursor&$select=...&$orderby=DocEntry&$top=batch
 * @param {any} session
 * @param {number} cursor
 * @param {number} batchSize
 * @param {InvoiceSyncDeps} deps
 * @returns {Promise<any[]>} Array de Invoices con DocumentLines expandidas.
 */
async function fetchInvoices(session, cursor, batchSize, deps) {
  const select = 'DocEntry,DocNum,DocDate,DocumentStatus,CardCode,CardName,DocumentLines';
  const endpoint =
    `/b1s/v1/Invoices?$filter=DocEntry gt ${cursor}` +
    `&$select=${encodeURIComponent(select)}` +
    `&$orderby=DocEntry&$top=${batchSize}`;
  const res = await sapGet(session, endpoint, deps);
  if (res.status !== 200) {
    throw new Error(`fetchInvoices status=${res.status}`);
  }
  return (res.body && res.body.value) || [];
}

/**
 * Invoices anotadas para volver a leer.
 * @param {InvoiceSyncDeps} deps
 * @returns {Promise<number[]>}
 */
async function readRecheck(deps) {
  const data = (await deps.fbDb.doc(SYNC_STATE_DOC).get()).data() || {};
  const list = Array.isArray(data.recheckInvoiceDocEntries) ? data.recheckInvoiceDocEntries : [];
  return list.map(Number).filter((/** @type {number} */ n) => n > 0);
}

/**
 * Saca las resueltas y agrega las que fallaron. En transacción: el sync manual
 * y el programado pueden correr a la vez.
 * @param {InvoiceSyncDeps} deps
 * @param {Set<number>} resueltas
 * @param {Set<number>} fallidas
 */
async function updateRecheck(deps, resueltas, fallidas) {
  if (resueltas.size === 0 && fallidas.size === 0) return;
  const ref = deps.fbDb.doc(SYNC_STATE_DOC);
  await deps.fbDb.runTransaction(async (/** @type {any} */ tx) => {
    const data = (await tx.get(ref)).data() || {};
    const prev = Array.isArray(data.recheckInvoiceDocEntries) ? data.recheckInvoiceDocEntries : [];
    const next = prev.map(Number).filter((/** @type {number} */ n) => !resueltas.has(n));
    for (const n of fallidas) if (!next.includes(n)) next.push(n);
    tx.set(ref, { recheckInvoiceDocEntries: next }, { merge: true });
  });
}

/**
 * Una Invoice puntual. A diferencia del listado, trae `Cancelled`.
 * @param {any} session
 * @param {number} docEntry
 * @param {InvoiceSyncDeps} deps
 * @returns {Promise<any>}
 */
async function fetchInvoice(session, docEntry, deps) {
  const select = 'DocEntry,DocNum,DocDate,DocumentStatus,Cancelled,CardCode,CardName,DocumentLines';
  const res = await sapGet(
    session,
    `/b1s/v1/Invoices(${docEntry})?$select=${encodeURIComponent(select)}`,
    deps
  );
  if (res.status !== 200 || !Array.isArray(res.body?.DocumentLines)) {
    throw new Error(`fetchInvoice ${docEntry} status=${res.status}`);
  }
  return res.body;
}

/**
 * Query SAP: /Orders({soDocEntry})?$select=DocEntry,DocumentLines
 * @param {any} session
 * @param {number} soDocEntry
 * @param {InvoiceSyncDeps} deps
 * @returns {Promise<any|null>}
 */
async function fetchSalesOrder(session, soDocEntry, deps) {
  const endpoint = `/b1s/v1/Orders(${soDocEntry})?$select=DocEntry,DocumentLines`;
  const res = await sapGet(session, endpoint, deps);
  if (res.status === 404) return null;
  // Un error transitorio no es "sin orden": el caller la anota para reintentar.
  if (res.status !== 200) throw new Error(`fetchSalesOrder ${soDocEntry} status=${res.status}`);
  return res.body || null;
}

/**
 * Oferta del pedido al que alguien vinculó a mano una orden que en SAP no
 * salió de ninguna oferta. 0 si no hay exactamente uno.
 * @param {number} soDocEntry
 * @param {InvoiceSyncDeps} deps
 * @returns {Promise<number>}
 */
async function ofertaDeOrdenVinculada(soDocEntry, deps) {
  const snap = await deps.fbDb
    .collection('pedidos')
    .where('transferidoSAP.orderDocEntry', '==', soDocEntry)
    .get();
  /** @type {number[]} */
  const ofertas = [];
  snap.forEach((/** @type {any} */ d) => {
    const t = (d.data() || {}).transferidoSAP || {};
    if (t.orderLinkedManually && Number(t.docEntry) > 0) ofertas.push(Number(t.docEntry));
  });
  return ofertas.length === 1 ? ofertas[0] : 0;
}

/**
 * Dada una Invoice, resuelve el sqDocEntry a partir del lineage.
 * Invoice.Line.BaseType=17 -> SO.DocEntry.
 * Luego SO.Line.BaseType=23 -> SQ.DocEntry.
 *
 * Puede haber multiples SQ referenciadas si una SO se armo con lineas de
 * varias SQ. Devolvemos array de {sqDocEntry, soDocEntry, itemCode, qty, lineNum}.
 *
 * @param {any} session
 * @param {any} invoice
 * @param {InvoiceSyncDeps} deps
 * @returns {Promise<{sqDocEntry: number, soDocEntry: number, itemCode: string, qty: number, lineNum: number}[]>}
 */
async function resolveLineage(session, invoice, deps) {
  const out = [];
  const lines = invoice.DocumentLines || [];
  // Cache de SO fetches para evitar re-fetch de la misma SO si aparece
  // en multiples lineas de la invoice.
  const soCache = new Map();

  for (const line of lines) {
    if (Number(line.BaseType) !== BASE_TYPE_ORDER) continue; // solo lineas Invoice->SO
    const soDocEntry = Number(line.BaseEntry);
    if (!soDocEntry) continue;

    /** @type {any} */
    let so;
    if (soCache.has(soDocEntry)) {
      so = soCache.get(soDocEntry);
    } else {
      so = await fetchSalesOrder(session, soDocEntry, deps);
      const conOferta = (so?.DocumentLines || []).some(
        (/** @type {any} */ l) => Number(l.BaseType) === BASE_TYPE_QUOTATION
      );
      if (so && !conOferta) {
        so = { ...so, ofertaVinculada: await ofertaDeOrdenVinculada(soDocEntry, deps) };
      }
      soCache.set(soDocEntry, so);
    }
    if (!so || !Array.isArray(so.DocumentLines)) continue;

    // BaseLine matchea line-por-line entre Invoice.Line y SO.Line.
    const soLine = so.DocumentLines.find(
      (/** @type {any} */ l) => Number(l.LineNum) === Number(line.BaseLine)
    );
    if (!soLine) continue;
    const sqDocEntry =
      Number(soLine.BaseType) === BASE_TYPE_QUOTATION
        ? Number(soLine.BaseEntry)
        : so.ofertaVinculada;
    if (!sqDocEntry) continue;

    out.push({
      sqDocEntry,
      soDocEntry,
      itemCode: line.ItemCode,
      qty: Number(line.Quantity) || 0,
      lineNum: Number(line.LineNum) || 0,
    });
  }

  return out;
}

/**
 * Busca pedidos-app que matcheen los sqDocEntry dados. Incluye pedidos con
 * `closedAt`: una factura de reserva puede llegar después del cierre automático
 * falso y debe reparar ese estado dentro de la misma transacción. Devuelve
 * un Map<sqDocEntry, [pedidoAppId]> (puede haber multiples pedidos que
 * apunten al mismo sqDocEntry — anomalia, se reporta como orphan).
 *
 * EXPORTED para testing (regression Bug #1).
 *
 * No se filtra `closedAt`: la evidencia de lineage SAP es la autorización para
 * reconciliar. La idempotencia por `appliedInvoiceDocEntries` evita duplicar
 * cantidades en reintentos.
 *
 * @param {InvoiceSyncDeps} deps
 * @param {number[]} sqDocEntries
 * @returns {Promise<Map<number, string[]>>}
 */
export async function findPedidosBySqDocEntry(deps, sqDocEntries) {
  const result = new Map();
  if (!sqDocEntries.length) return result;
  // Firestore no permite `in` con >30 valores en el mismo query.
  const chunks = [];
  for (let i = 0; i < sqDocEntries.length; i += 30) {
    chunks.push(sqDocEntries.slice(i, i + 30));
  }
  for (const chunk of chunks) {
    const snap = await deps.fbDb
      .collection('pedidos')
      .where('transferidoSAP.docEntry', 'in', chunk)
      .get();
    snap.forEach((/** @type {any} */ doc) => {
      const data = doc.data() || {};
      const de = Number(data.transferidoSAP && data.transferidoSAP.docEntry);
      if (!de) return;
      const list = result.get(de) || [];
      list.push(doc.id);
      result.set(de, list);
    });
  }
  return result;
}

/**
 * Aplica un match Invoice->pedido: incrementa qtyInvoiced en las lineas
 * correspondientes, recalcula qtyOpen, marca state='invoiced' si qtyOpen<=0,
 * cierra el pedido si TODAS las lineas quedaron cerradas.
 *
 * IDEMPOTENCIA: cada pedido lleva sapLinkage.appliedInvoiceDocEntries[]. Si
 * este invoiceDocEntry ya esta, retorna null (skip). Sin esta guardia, un
 * rerun de la CF (o un reprocesamiento manual) duplicaria qtyInvoiced.
 *
 * MATCHING POR SKU: SAP puede tener varias lineas con el mismo itemCode en
 * una Invoice (poco frecuente pero posible). Sumamos todas antes de asignar
 * a la (unica) linea del pedido con ese code.
 *
 * ATOMICIDAD: toda la operacion (read + check idempotencia + modify + write)
 * corre dentro de `runTransaction`. Esto cierra el race window donde dos
 * ticks simultaneos de la CF (scheduler retryCount:1 + clock drift) podian
 * leer el mismo snapshot sin el invoiceDocEntry en appliedInvoiceDocEntries,
 * ambos computar nuevos qtyInvoiced, y pisarse mutuamente -> double-count
 * o perdida de writes. Firestore detecta conflict en commit y reintenta la
 * transaccion automaticamente (hasta 5 intentos default). El idempotency
 * check dentro del critical section garantiza que el segundo intento vea
 * el appliedInvoiceDocEntries ya actualizado y retorne null.
 *
 * @param {InvoiceSyncDeps} deps
 * @param {SyncMatch} match
 * @returns {Promise<{ closed: boolean } | null>} null si skip por idempotencia
 */
export async function applyInvoiceMatch(deps, match) {
  const pedidoRef = deps.fbDb.collection('pedidos').doc(match.pedidoAppId);
  return await deps.fbDb.runTransaction(async (/** @type {any} */ tx) => {
    const snap = await tx.get(pedidoRef);
    if (!snap.exists) return null;
    const data = snap.data() || {};
    const sapLinkage = data.sapLinkage || {};
    const applied = Array.isArray(sapLinkage.appliedInvoiceDocEntries)
      ? sapLinkage.appliedInvoiceDocEntries
      : [];
    // Idempotency guard DENTRO del critical section — garantiza que un
    // retry por conflict (o un segundo tick concurrente que gane la carrera)
    // vea el appliedInvoiceDocEntries ya actualizado y skipee.
    if (applied.includes(match.invoiceDocEntry)) return null;

    // Sumar qty por itemCode (SAP puede tener multiples lineas mismo SKU).
    /** @type {Map<string, number>} */
    const invoicedByCode = new Map();
    for (const il of match.lines || []) {
      const code = String(il.itemCode || '').toUpperCase();
      if (!code) continue;
      invoicedByCode.set(code, (invoicedByCode.get(code) || 0) + (Number(il.qty) || 0));
    }

    // Estados que NO reciben invoice: la linea nunca viajo a SAP como parte de
    // este SQ (BO/ASIG) o fue explicitamente removida (cancelled/recycled).
    // Aplica al escenario post-split (E2/E3) donde un pedido puede tener 2
    // lineas del mismo SKU: {qty:70, state:'confirmed'} + {qty:30, state:'BO'}.
    // Sin este skip, un invoice por 70 se aplicaria a AMBAS lineas duplicando
    // qtyInvoiced (bug latente pre-split, unmasked por E2/E3).
    //
    // v1281 (2026-10-19): sumar 'closed_stale' (helper computeStaleLineClosure
    // post-pago full) y 'legacy' (pre-migracion, intocable). Sin este fix, una
    // nota de credito tardia sobre un pedido ya cobrado con linea cerrada por
    // v1281 entraba al pass 2 y pisaba state='closed_stale' con 'invoiced' →
    // perdia trazabilidad y rompia idempotencia del helper (HIGH silent-failure
    // hunter 2026-10-19).
    const SKIP_STATES = new Set(['BO', 'ASIG', 'cancelled', 'recycled', 'closed_stale', 'legacy']);

    const lines = Array.isArray(data.lines) ? [...data.lines] : [];
    /** @type {Map<string, number>} */
    const remaining = new Map(invoicedByCode);
    let anyLineChanged = false;

    // Pass 1: consumir contra qtyOpen (invoicing normal).
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l || !l.code) continue;
      if (SKIP_STATES.has(l.state)) continue;
      const up = String(l.code).toUpperCase();
      const rem = remaining.get(up) || 0;
      if (rem <= 0) continue;
      const qty = Number(l.qty) || 0;
      const already = Number(l.qtyInvoiced) || 0;
      const cancelled = Number(l.qtyCancelled) || 0;
      const recycled = Number(l.qtyRecycled) || 0;
      const openBefore = Math.max(qty - already - cancelled - recycled, 0);
      if (openBefore <= 0) continue; // pass 2 maneja overflow
      const applyQty = Math.min(rem, openBefore);
      const newInvoiced = already + applyQty;
      const qtyOpen = Math.max(qty - newInvoiced - cancelled - recycled, 0);
      /** @type {Record<string, any>} */
      const patch = { qtyInvoiced: newInvoiced, qtyOpen };
      if (qtyOpen <= 0 && l.state !== 'invoiced' && l.state !== 'cancelled') {
        patch.state = 'invoiced';
      }
      lines[i] = Object.assign({}, l, patch);
      remaining.set(up, rem - applyQty);
      anyLineChanged = true;
    }

    // Pass 2: overflow (notas de credito / ajustes). Aplica lo que sobre a la
    // primera linea eligible con el mismo code que ya haya sido invoiced.
    // Preserva el comportamiento historico donde un invoice adicional post-cierre
    // suma a qtyInvoiced aunque exceda qty (auditoria de ajustes).
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l || !l.code) continue;
      if (SKIP_STATES.has(l.state)) continue;
      const up = String(l.code).toUpperCase();
      const rem = remaining.get(up) || 0;
      if (rem <= 0) continue;
      const already = Number(l.qtyInvoiced) || 0;
      const newInvoiced = already + rem;
      lines[i] = Object.assign({}, l, { qtyInvoiced: newInvoiced });
      remaining.set(up, 0);
      anyLineChanged = true;
    }

    if (!anyLineChanged) return null;

    const nowIso = new Date().toISOString();
    const anyStillOpen = lines.some((l) => (Number(l && l.qtyOpen) || 0) > 0);
    /** @type {Record<string, any>} */
    const update = {
      lines,
      updatedAt: nowIso,
      sapLinkage: Object.assign({}, sapLinkage, {
        lastInvoiceDocEntry: match.invoiceDocEntry,
        lastSyncAt: nowIso,
        appliedInvoiceDocEntries: [...applied, match.invoiceDocEntry],
      }),
    };
    // Planner Kanban timestamp (Bug #1 — "cuánto tiempo lleva en Facturar"):
    // registrar la primera vez que apareció una invoice para este pedido.
    // Idempotente: solo se escribe cuando appliedInvoiceDocEntries estaba vacío
    // ANTES de este match, y preserva la primera fecha ante invoices subsiguientes.
    if (applied.length === 0 && !data.firstInvoicedAt) {
      const docDate = match.recheck ? Date.parse(match.invoiceDocDate) : Number.NaN;
      update.firstInvoicedAt = Number.isFinite(docDate) ? new Date(docDate).toISOString() : nowIso;
    }
    const autoManualClosure = isAutomaticManualClosure(data);
    if (autoManualClosure) {
      // La factura vinculada demuestra que el cierre automático era falso.
      // Preservamos el evento en transferidoSAP.sapClosureHistory y solo
      // limpiamos el estado activo; nunca borramos líneas ni demanda.
      update['transferidoSAP.closedManuallyInSap'] = deleteOrNull(deps);
      update['transferidoSAP.sapDocumentStatus'] = deleteOrNull(deps);
      update['transferidoSAP.closedManuallyDetectedAt'] = deleteOrNull(deps);
      update['transferidoSAP.sapClosureHistory'] = appendClosureRepairHistory(data, match, nowIso);
      update['transferidoSAP.sapClosureRepair'] = {
        repairedAt: nowIso,
        reason: 'linked_sap_invoice',
        sqDocEntry: match.sqDocEntry,
        soDocEntry: match.soDocEntry,
        invoiceDocEntry: match.invoiceDocEntry,
        invoiceDocNum: match.invoiceDocNum,
      };
    }
    let closed = false;
    if (!anyStillOpen && (!data.closedAt || autoManualClosure)) {
      update.closedAt = nowIso;
      update.closedReason = 'all_invoiced';
      update.closedBy = deleteOrNull(deps);
      closed = true;
    } else if (autoManualClosure) {
      // Facturación parcial: vuelve al flujo normal para que las unidades
      // restantes no queden ocultas por un candado de cierre manual.
      // null, no borrado: las búsquedas de abiertos (closedAt == null) no
      // encuentran un documento sin el campo.
      update.closedAt = null;
      update.closedReason = deleteOrNull(deps);
      update.closedBy = deleteOrNull(deps);
    }
    tx.update(pedidoRef, update);
    return { closed };
  });
}

/**
 * Ejecuta un run del sync.
 * @param {InvoiceSyncDeps} deps
 * @returns {Promise<SyncResult>}
 */
export async function syncSapInvoices(deps) {
  const log = deps.log || (() => {});
  const batchSize = deps.batchSize || DEFAULT_BATCH_SIZE;
  const mode = await readSyncMode(deps);
  const cursorBefore = await readCursor(deps);

  /** @type {SyncMatch[]} */
  const matches = [];
  /** @type {SyncOrphan[]} */
  const orphans = [];
  /** @type {string[]} */
  const errors = [];

  let session;
  try {
    session = deps.session || (await sapLogin(deps));
  } catch (e) {
    errors.push(`sapLogin: ${String(e)}`);
    return {
      cursorBefore,
      cursorAfter: cursorBefore,
      invoicesRead: 0,
      matches,
      orphans,
      errors,
      mode,
    };
  }

  let invoicesRead = 0;
  let maxDocEntry = cursorBefore;

  try {
    const invoices = await fetchInvoices(session, cursorBefore, batchSize, deps);
    invoicesRead = invoices.length;

    /** @type {Set<number>} */
    const rechecked = new Set();
    /** @type {Set<number>} */
    const toRecheck = new Set();
    if (mode === 'active' && !deps.omitirRelectura) {
      for (const docEntry of (await readRecheck(deps)).slice(0, RECHECK_BATCH)) {
        try {
          invoices.push(await fetchInvoice(session, docEntry, deps));
          rechecked.add(docEntry);
        } catch (e) {
          errors.push(`recheck: ${String(e)}`); // sigue anotada
        }
      }
    }

    // 1) Resolver lineage de cada invoice
    /** @type {Map<number, {invoice: any, lineage: Array<{sqDocEntry: number, soDocEntry: number, itemCode: string, qty: number, lineNum: number}>}>} */
    const perInvoice = new Map();
    const allSqDocEntries = new Set();
    for (const inv of invoices) {
      const docEntry = Number(inv.DocEntry);
      if (docEntry > maxDocEntry) maxDocEntry = docEntry;
      // Una factura anulada no es evidencia de entrega/facturación. Se deja
      // pasar el cursor, pero no se arma lineage ni se muta ningún pedido.
      if (String(inv.Cancelled || inv.Canceled || '') === 'tYES') continue;
      try {
        const lineage = await resolveLineage(session, inv, deps);
        perInvoice.set(docEntry, { invoice: inv, lineage });
        for (const l of lineage) allSqDocEntries.add(l.sqDocEntry);
        if (!lineage.length) {
          orphans.push({
            invoiceDocEntry: docEntry,
            invoiceDocNum: inv.DocNum,
            reason: 'no_lineage_to_sq',
            detail: `Invoice sin lineas BaseType=17->23`,
          });
        }
      } catch (e) {
        toRecheck.add(docEntry);
        orphans.push({
          invoiceDocEntry: docEntry,
          invoiceDocNum: inv.DocNum,
          reason: 'so_fetch_failed',
          detail: String(e),
        });
      }
    }

    // 2) Batch query a Firestore para matchear sqDocEntry -> pedidoAppId
    const sqToPedidos = await findPedidosBySqDocEntry(deps, Array.from(allSqDocEntries));

    // 3) Armar matches / orphans
    for (const [docEntry, { invoice, lineage }] of perInvoice) {
      if (!lineage.length) continue; // ya reportado arriba
      const linesBySq = new Map();
      for (const l of lineage) {
        const arr = linesBySq.get(l.sqDocEntry) || [];
        arr.push(l);
        linesBySq.set(l.sqDocEntry, arr);
      }
      for (const [sqDocEntry, lines] of linesBySq) {
        const pedidoIds = sqToPedidos.get(sqDocEntry) || [];
        if (!pedidoIds.length) {
          orphans.push({
            invoiceDocEntry: docEntry,
            invoiceDocNum: invoice.DocNum,
            reason: 'no_pedido_match',
            detail: `sqDocEntry=${sqDocEntry} sin pedido-app`,
          });
          continue;
        }
        if (pedidoIds.length > 1) {
          orphans.push({
            invoiceDocEntry: docEntry,
            invoiceDocNum: invoice.DocNum,
            reason: 'multi_pedido_match',
            detail: `sqDocEntry=${sqDocEntry} matchea ${pedidoIds.length} pedidos: ${pedidoIds.join(',')}`,
          });
          continue;
        }
        matches.push({
          invoiceDocEntry: docEntry,
          invoiceDocNum: invoice.DocNum,
          invoiceDocDate: invoice.DocDate || '',
          cardCode: invoice.CardCode || '',
          sqDocEntry,
          soDocEntry: lines[0] ? lines[0].soDocEntry : null,
          pedidoAppId: pedidoIds[0],
          lines: lines.map((/** @type {any} */ l) => ({
            itemCode: l.itemCode,
            qty: l.qty,
            lineNum: l.lineNum,
          })),
          ...(rechecked.has(docEntry) ? { recheck: true } : {}),
        });
      }
    }

    // 4) En modo 'active' (E5 cutover), aplicar los matches a los pedidos.
    // Idempotencia: cada linea del pedido trackea sapLinkage.appliedInvoiceDocEntries
    // -> un rerun no duplica qtyInvoiced. Errores individuales van a errors[]
    // sin abortar el batch (los pedidos que si aplican quedan actualizados;
    // los que fallan quedan intactos y no vuelven a intentarse hasta que la
    // Invoice reaparezca — no reaparece porque el cursor ya avanzo).
    // v1172 (audit 2026-10-07, Backend H1): track docEntries con error para
    // retroceder el cursor al min(failed)-1 y permitir retry en siguiente run.
    // Antes: cursor avanzaba siempre a maxDocEntry → Invoices con error en
    // applyInvoiceMatch (e.g. race Firestore update) nunca se reprocesaban
    // porque la Invoice ya estaba "pasada" en el cursor. Datos silenciosamente
    // desincronizados.
    /** @type {number[]} */
    const failedInvoiceDocEntries = [];
    if (mode === 'active') {
      for (const match of matches) {
        try {
          const applied = await applyInvoiceMatch(deps, match);
          if (applied)
            log('applyInvoiceMatch OK', {
              pedidoAppId: match.pedidoAppId,
              invoiceDocEntry: match.invoiceDocEntry,
              closed: applied.closed,
            });
        } catch (e) {
          errors.push(
            `applyInvoiceMatch pedidoAppId=${match.pedidoAppId} invoice=${match.invoiceDocEntry}: ${String(e)}`
          );
          // Una releída no puede mover el cursor: vuelve a la lista.
          if (match.recheck) toRecheck.add(Number(match.invoiceDocEntry));
          else failedInvoiceDocEntries.push(Number(match.invoiceDocEntry) || 0);
        }
      }
    }

    // 5) Escribir cursor (antes, la lista de reintento: si esto falla, la
    // corrida siguiente vuelve a leer las mismas Invoices).
    if (mode === 'active') await updateRecheck(deps, rechecked, toRecheck);
    // v1172 Backend H1: si hay errors en applyInvoiceMatch, retroceder el
    // cursor para que proxima run reintente desde la minima Invoice fallida.
    // Si todo OK, avanzar a maxDocEntry normal.
    let cursorToWrite = maxDocEntry;
    if (failedInvoiceDocEntries.length > 0) {
      const minFailed = Math.min(...failedInvoiceDocEntries.filter((n) => n > 0));
      if (Number.isFinite(minFailed) && minFailed > 0) {
        cursorToWrite = Math.max(cursorBefore, minFailed - 1);
        log('syncSapInvoices cursor rollback for retry', {
          failedCount: failedInvoiceDocEntries.length,
          minFailed,
          cursorBefore,
          cursorToWrite,
          originalMax: maxDocEntry,
        });
      }
    }
    if (cursorToWrite > cursorBefore) {
      await writeCursor(deps, cursorToWrite, mode);
    }
  } catch (e) {
    errors.push(`syncSapInvoices: ${String(e)}`);
  } finally {
    if (!deps.session) await sapLogout(session, deps);
  }

  log('syncSapInvoices done', {
    mode,
    cursorBefore,
    cursorAfter: maxDocEntry,
    invoicesRead,
    matches: matches.length,
    orphans: orphans.length,
    errors: errors.length,
  });

  return {
    cursorBefore,
    cursorAfter: maxDocEntry,
    invoicesRead,
    matches,
    orphans,
    errors,
    mode,
  };
}
