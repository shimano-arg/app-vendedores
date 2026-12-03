// @ts-check
/**
 * v1053 (2026-09-24): syncSapQuotationClosures — detecta SQs cerradas
 * MANUALMENTE en SAP (Close Document, sin convertir a SO ni facturar) y
 * cierra el pedido-app correspondiente en Firestore.
 *
 * Precedente: 2026-09-23 Mariano reportó 4 pedidos que seguían en la
 * columna "Oferta" del Planner Kanban aunque los vendedores CERRARON las
 * SQs manualmente en SAP (SQs 2000123, 2000155, 2000220, 2000221). Fix
 * manual: scripts/close-manual-sap-sqs-2026-09-23.cjs. Este core es el
 * fix estructural para no depender de scripts one-shot cada vez.
 *
 * Diferencia con syncSapOrdersToApp: aquel enriquece el pedido cuando detecta
 * conversión SQ→SO. Este clasifica una SQ cerrada y solo conserva el motivo
 * manual cuando una lectura completa confirma que no hay documentos posteriores.
 *
 * Estrategia:
 * 1. Lista pedidos-app abiertos y cierres automáticos previos para reparación.
 * 2. Enumera SQs `bost_Close` no anuladas por DocEntry.
 * 3. Lee la SQ y valida cada SO candidata por BaseType=23, BaseEntry y
 *    BaseLine. NumAtCard solo sirve para encontrar candidatos; no es evidencia.
 * 4. Si la lectura está incompleta, queda en retry. Si hay vínculo, persiste la
 *    SO y limpia únicamente el cierre automático falso. Solo una respuesta
 *    completa sin destino posterior puede crear `sap_manual_close`.
 *
 * IDEMPOTENCIA: el cierre se escribe dentro de una transacción y las
 * reparaciones se activan solo para el sentinel automático. Correr N veces
 * seguidas no duplica historial ni cantidades.
 *
 * FAIL-SAFE (evita cierres accidentales):
 * - Filtro doble: SAP dice bost_Close + Cancelled=tNO (defensivo por si SAP
 *   cambia el semantics de Cancelled). Una consulta fallida, incompleta o
 *   ambigua no escribe ningún cierre.
 * - Si el listado de pedidos-app está vacío → no consultamos SAP (ahorra 1
 *   login/session).
 *
 * COSTO: 1 SL session + N GETs a /Quotations (default 20/page,
 * LOOKAHEAD=2000 → ~100 GETs). Cada 15min tick.
 *
 * Testeable con mocks de fetch + fbDb.
 */

import { sapGet, sapLogin, sapLogout } from './sap-sl-client.js';

const DEFAULT_BATCH_SIZE = 100;
const BASE_TYPE_QUOTATION = 23;
const TARGET_TYPE_ORDER = 17;
const AUTO_CLOSURE_REASON = 'sap_manual_close';
const AUTO_CLOSURE_BY = 'cf-auto/syncSapQuotationClosures';
// LOOKAHEAD de SQs cerradas a escanear. Alineado con syncSapOrdersToApp v1045
// (ORDERS_LOOKAHEAD=2000) y syncSapPaymentsToApp v1048 (INVOICES_LOOKAHEAD=2000).
// A ~30 SQs/día closed en steady state, 2000 cubre ~66 días — más que suficiente
// para que un cierre manual no quede fuera de la ventana en 2 ticks (30min).
const DEFAULT_CLOSED_LOOKAHEAD = 2000;

/**
 * @typedef {Object} SyncQuotationClosuresDeps
 * @property {(url: string, init?: RequestInit) => Promise<Response>} fetch
 * @property {{ url: string, companyDB: string, userName: string, password: string }} sapConfig
 * @property {any} fbDb Firestore Admin instance.
 * @property {any} [FieldValue] firestore.FieldValue (para .delete() en race-victim repair).
 * @property {(msg: string, extra?: Record<string, unknown>) => void} [log]
 * @property {number} [batchSize] Cuantos pedidos por corrida (default 100).
 * @property {number} [closedLookahead] Cuantas SQs cerradas escanear (default 2000).
 * @property {() => Date} [now] Inyectable para tests.
 *
 * @typedef {Object} SyncQuotationClosuresResult
 * @property {number} checked Cuantos pedidos-app candidatos se procesaron.
 * @property {number} closedInApp Cuantos se cerraron en Firestore por match.
 * @property {number} sapClosedScanned Cuantas SQs closed leyó de SAP.
 * @property {number} errors Cuantos fallaron por update Firestore.
 */

/**
 * Lista pedidos-app candidatos a cierre manual:
 * - closedAt = null (aún abiertos).
 * - transferidoSAP.docEntry seteado (SQ existe en SAP).
 * - transferidoSAP.orderDocEntry ausente (no convertida a SO).
 * - Ninguna línea con qtyInvoiced > 0 (no facturada).
 * - paidStatus ausente (no cobrada).
 *
 * @param {SyncQuotationClosuresDeps} deps
 * @param {number} limit
 * @returns {Promise<Array<{id: string, sqDocEntry: number}>>}
 */
export async function listCandidatePedidos(deps, limit) {
  // v1102: dos queries — pedidos abiertos (comportamiento original) + pedidos
  // marcados closedManuallyInSap:true (one-shot recheck de race victims v1095).
  // Con el guard v1102 por NumAtCard, si un pedido fue marcado erróneamente
  // como manual close pero en realidad tiene SO derivada, el handler lo
  // salva automáticamente (unset closure flags + set orderDocEntry).
  // Cuando ya no queden race victims, esta segunda query devuelve 0 resultados
  // y no genera overhead adicional.
  const snapOpen = await deps.fbDb.collection('pedidos').where('closedAt', '==', null).get();
  const snapClosedManually = await deps.fbDb
    .collection('pedidos')
    .where('transferidoSAP.closedManuallyInSap', '==', true)
    .get();
  /** @type {Array<{id: string, sqDocEntry: number, alreadyClosed?: boolean}>} */
  const candidates = [];
  /** @type {Set<string>} */
  const seenIds = new Set();
  /**
   * @param {any} d
   * @param {boolean} alreadyClosed
   */
  const push = (d, alreadyClosed) => {
    if (seenIds.has(d.id)) return;
    const data = d.data() || {};
    const t = data.transferidoSAP || {};
    const sqDocEntry = Number(t.docEntry);
    if (!Number.isFinite(sqDocEntry) || sqDocEntry <= 0) return;
    // Firestore query below is exact in production; keeping this client-side
    // guard also makes the repair path safe with emulators/fakes that return a
    // broader snapshot than requested.
    if (alreadyClosed && t.closedManuallyInSap !== true) return;
    if (!alreadyClosed && t.orderDocEntry) return;
    if (!alreadyClosed && t.closedManuallyInSap) return; // ya cerrados van al otro snap
    if (!alreadyClosed && (data.paidStatus === 'partial' || data.paidStatus === 'paid')) return;
    const lineas = Array.isArray(data.lines)
      ? data.lines
      : Array.isArray(data.items)
        ? data.items
        : [];
    if (!alreadyClosed && lineas.some((/** @type {any} */ l) => (Number(l?.qtyInvoiced) || 0) > 0))
      return;
    candidates.push({ id: d.id, sqDocEntry, alreadyClosed });
    seenIds.add(d.id);
  };
  snapOpen.forEach((/** @type {any} */ d) => push(d, false));
  snapClosedManually.forEach((/** @type {any} */ d) => push(d, true));
  candidates.sort(
    (/** @type {{sqDocEntry: number}} */ a, /** @type {{sqDocEntry: number}} */ b) =>
      a.sqDocEntry - b.sqDocEntry
  );
  return candidates.slice(0, limit);
}

/**
 * GET de una SQ individual. El endpoint single devuelve DocumentLines inline
 * (a diferencia de `$expand`, que el Service Layer de esta company rechaza).
 * La respuesta se considera incompleta si no trae el array de líneas: en ese
 * caso no tenemos una prueba suficiente para cerrar manualmente.
 *
 * @param {import('./sap-sl-client.js').SapSession} session
 * @param {SyncQuotationClosuresDeps} deps
 * @param {number} sqDocEntry
 * @returns {Promise<{ok: true, quotation: any} | {ok: false, error: string}>}
 */
export async function fetchQuotationDetail(session, deps, sqDocEntry) {
  let resp;
  try {
    resp = await sapGet(
      session,
      `/b1s/v1/Quotations(${sqDocEntry})?$select=${encodeURIComponent('DocEntry,DocNum,DocumentStatus,Cancelled,DocumentLines')}`,
      deps
    );
  } catch (e) {
    return {
      ok: false,
      error: 'Quotation detail threw: ' + ((e && /** @type {any} */ (e).message) || String(e)),
    };
  }
  if (resp.status !== 200) return { ok: false, error: `Quotation detail status=${resp.status}` };
  const quotation = resp.body || null;
  if (!quotation || !Array.isArray(quotation.DocumentLines)) {
    return { ok: false, error: 'Quotation detail sin DocumentLines' };
  }
  return { ok: true, quotation };
}

/**
 * Obtiene una SO por DocEntry con sus líneas de origen. Se usa únicamente
 * cuando el DocEntry viene de una relación SAP (TargetEntry) o de una fila
 * candidata de NumAtCard; nunca se cruza por cliente, fecha o importe.
 *
 * @param {import('./sap-sl-client.js').SapSession} session
 * @param {SyncQuotationClosuresDeps} deps
 * @param {number} soDocEntry
 * @returns {Promise<{ok: true, order: any} | {ok: false, error: string}>}
 */
export async function fetchSalesOrderDetail(session, deps, soDocEntry) {
  let resp;
  try {
    resp = await sapGet(
      session,
      `/b1s/v1/Orders(${soDocEntry})?$select=${encodeURIComponent('DocEntry,DocNum,NumAtCard,DocumentLines')}`,
      deps
    );
  } catch (e) {
    return {
      ok: false,
      error: 'Order detail threw: ' + ((e && /** @type {any} */ (e).message) || String(e)),
    };
  }
  if (resp.status !== 200) return { ok: false, error: `Order detail status=${resp.status}` };
  const order = resp.body || null;
  if (!order || !Array.isArray(order.DocumentLines)) {
    return { ok: false, error: 'Order detail sin DocumentLines' };
  }
  return { ok: true, order };
}

/**
 * Consulta candidatos por NumAtCard. NumAtCard solo reduce el universo: una
 * fila coincidente se valida después con BaseType/BaseEntry/BaseLine.
 *
 * @param {import('./sap-sl-client.js').SapSession} session
 * @param {SyncQuotationClosuresDeps} deps
 * @param {string} pedidoId
 * @returns {Promise<{ok: true, rows: any[]} | {ok: false, error: string}>}
 */
export async function findOrderCandidatesByNumAtCard(session, deps, pedidoId) {
  const escaped = String(pedidoId).replace(/'/g, "''");
  let resp;
  try {
    resp = await sapGet(
      session,
      '/b1s/v1/Orders' +
        `?$filter=${encodeURIComponent(`NumAtCard eq '${escaped}'`)}` +
        `&$select=${encodeURIComponent('DocEntry,DocNum,NumAtCard,DocumentLines')}`,
      deps
    );
  } catch (e) {
    return {
      ok: false,
      error: 'Orders NumAtCard threw: ' + ((e && /** @type {any} */ (e).message) || String(e)),
    };
  }
  if (resp.status !== 200) return { ok: false, error: `Orders NumAtCard status=${resp.status}` };
  if (!resp.body || !Array.isArray(resp.body.value)) {
    return { ok: false, error: 'Orders NumAtCard sin value completo' };
  }
  return { ok: true, rows: resp.body.value };
}

/**
 * Verifica una relación SQ -> SO por línea. `BaseLine` debe apuntar a una
 * línea real de la SQ; así un SO que solo comparte NumAtCard no alcanza.
 *
 * @param {any} order
 * @param {number} sqDocEntry
 * @param {any[]} quotationLines
 * @returns {{docEntry: number, docNum: number|null, baseLines: number[]} | null}
 */
export function verifySalesOrderQuotationLink(order, sqDocEntry, quotationLines) {
  const soDocEntry = Number(order && order.DocEntry);
  if (!Number.isFinite(soDocEntry) || soDocEntry <= 0) return null;
  const validQuotationLines = new Set(
    quotationLines
      .map((/** @type {any} */ l, /** @type {number} */ i) => {
        const n = Number(l && l.LineNum);
        return Number.isFinite(n) ? n : i;
      })
      .filter((n) => Number.isFinite(n))
  );
  const baseLines = [];
  for (const line of Array.isArray(order.DocumentLines) ? order.DocumentLines : []) {
    if (Number(line && line.BaseType) !== BASE_TYPE_QUOTATION) continue;
    if (Number(line && line.BaseEntry) !== Number(sqDocEntry)) continue;
    const baseLine = Number(line && line.BaseLine);
    if (!Number.isFinite(baseLine) || !validQuotationLines.has(baseLine)) continue;
    baseLines.push(baseLine);
  }
  if (!baseLines.length) return null;
  const docNumRaw = Number(order.DocNum);
  return {
    docEntry: soDocEntry,
    docNum: Number.isFinite(docNumRaw) ? docNumRaw : null,
    baseLines: [...new Set(baseLines)],
  };
}

/**
 * Clasifica un SQ cerrado sin convertir la ausencia de una respuesta en un
 * cierre manual. Solo una SQ individual completa, sin destinos posteriores,
 * y una consulta dirigida sin candidatos permiten el cierre manual. Cualquier
 * error, fila ambigua o vínculo incompleto queda en retry.
 *
 * @param {import('./sap-sl-client.js').SapSession} session
 * @param {SyncQuotationClosuresDeps} deps
 * @param {{id: string, sqDocEntry: number}} candidate
 * @returns {Promise<{status: 'linked', order: any, quotation: any} | {status: 'manual', quotation: any} | {status: 'retry', error: string}>}
 */
export async function classifyClosedQuotation(session, deps, candidate) {
  const quoteResult = await fetchQuotationDetail(session, deps, candidate.sqDocEntry);
  if (!quoteResult.ok) return { status: 'retry', error: quoteResult.error };
  const quotation = quoteResult.quotation;
  if (String(quotation.DocumentStatus) !== 'bost_Close' || String(quotation.Cancelled) === 'tYES') {
    return { status: 'retry', error: 'Quotation detail cambió de estado durante la lectura' };
  }
  const quotationLines = quotation.DocumentLines;
  if (quotationLines.length === 0) {
    return { status: 'retry', error: 'Quotation detail sin líneas' };
  }
  // Para declarar "sin documentos posteriores" SAP debe haber devuelto el
  // estado de destino de cada línea. Si falta TargetType en alguna línea, la
  // respuesta es parcial y se reintenta en vez de inventar un cierre manual.
  if (
    quotationLines.some(
      (/** @type {any} */ line) => !line || !Object.keys(line).includes('TargetType')
    )
  ) {
    return { status: 'retry', error: 'Quotation detail sin TargetType completo' };
  }
  const targetEntries = [];
  for (const line of quotationLines) {
    const targetType = Number(line && line.TargetType);
    if (!Number.isFinite(targetType)) {
      return { status: 'retry', error: 'Quotation detail con TargetType inválido' };
    }
    if (targetType === -1) continue;
    if (targetType !== TARGET_TYPE_ORDER) {
      return {
        status: 'retry',
        error: `Quotation detail con TargetType no soportado: ${targetType}`,
      };
    }
    const target = Number(line && (line.TargetEntry ?? line.TrgetEntry));
    if (!Number.isFinite(target) || target <= 0) {
      return { status: 'retry', error: 'Quotation detail con TargetType orden sin TargetEntry' };
    }
    targetEntries.push(target);
  }

  const candidatesResult = await findOrderCandidatesByNumAtCard(session, deps, candidate.id);
  if (!candidatesResult.ok) return { status: 'retry', error: candidatesResult.error };
  const byDocEntry = new Map();
  for (const row of candidatesResult.rows) {
    const de = Number(row && row.DocEntry);
    if (Number.isFinite(de) && de > 0) byDocEntry.set(de, row);
  }
  for (const target of targetEntries) {
    if (!byDocEntry.has(target)) {
      const detail = await fetchSalesOrderDetail(session, deps, target);
      if (!detail.ok) return { status: 'retry', error: detail.error };
      byDocEntry.set(target, detail.order);
    }
  }

  const linked = [];
  for (const row of byDocEntry.values()) {
    let order = row;
    if (!Array.isArray(order.DocumentLines)) {
      const detail = await fetchSalesOrderDetail(session, deps, Number(order.DocEntry));
      if (!detail.ok) return { status: 'retry', error: detail.error };
      order = detail.order;
    }
    const link = verifySalesOrderQuotationLink(order, candidate.sqDocEntry, quotationLines);
    if (link) linked.push({ ...link, order });
  }
  if (linked.length > 1) {
    return { status: 'retry', error: `multiple linked orders for SQ ${candidate.sqDocEntry}` };
  }
  if (linked.length === 1) return { status: 'linked', order: linked[0], quotation };
  if (targetEntries.length > 0 || candidatesResult.rows.length > 0) {
    return { status: 'retry', error: `unverified order candidates for SQ ${candidate.sqDocEntry}` };
  }
  return { status: 'manual', quotation };
}

function deleteOrNull(/** @type {any} */ deps) {
  return deps.FieldValue && typeof deps.FieldValue.delete === 'function'
    ? deps.FieldValue.delete()
    : null;
}

function isAutomaticManualClosure(/** @type {any} */ data) {
  const t = data && data.transferidoSAP ? data.transferidoSAP : {};
  return (
    data &&
    data.closedReason === AUTO_CLOSURE_REASON &&
    data.closedBy === AUTO_CLOSURE_BY &&
    t.closedManuallyInSap === true
  );
}

function closureHistoryWithRepair(
  /** @type {any} */ data,
  /** @type {any} */ evidence,
  /** @type {string} */ repairedAt
) {
  const t = data && data.transferidoSAP ? data.transferidoSAP : {};
  const history = Array.isArray(t.sapClosureHistory) ? [...t.sapClosureHistory] : [];
  const prior = {
    closedAt: data.closedAt || null,
    closedReason: data.closedReason || null,
    closedBy: data.closedBy || null,
    repairedAt,
    repairReason: 'linked_sap_order',
    evidence: {
      sqDocEntry: evidence.sqDocEntry,
      soDocEntry: evidence.soDocEntry,
      soDocNum: evidence.soDocNum,
      baseLines: evidence.baseLines || [],
    },
  };
  const duplicate = history.some(
    (h) =>
      h &&
      h.repairedAt === repairedAt &&
      h.evidence &&
      h.evidence.soDocEntry === evidence.soDocEntry
  );
  if (!duplicate) history.push(prior);
  return history;
}

/**
 * Persiste el vínculo SQ→SO y, si corresponde, repara un cierre automático
 * falso. La lectura y la decisión de limpiar corren en una transacción para
 * no borrar un cierre legítimo que haya llegado en paralelo.
 */
async function persistLinkedOrder(
  /** @type {any} */ deps,
  /** @type {any} */ candidate,
  /** @type {any} */ linked,
  /** @type {string} */ nowIso
) {
  const ref = deps.fbDb.doc(`pedidos/${candidate.id}`);
  const apply = async (/** @type {any} */ tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { status: 'gone' };
    const data = snap.data() || {};
    /** @type {Record<string, any>} */
    const patch = {
      'transferidoSAP.orderDocEntry': linked.docEntry,
      'transferidoSAP.orderSyncedAt': nowIso,
    };
    if (linked.docNum !== null) patch['transferidoSAP.orderDocNum'] = linked.docNum;
    if (candidate.alreadyClosed && isAutomaticManualClosure(data)) {
      const del = deleteOrNull(deps);
      patch.closedAt = del;
      patch.closedReason = del;
      patch.closedBy = del;
      patch['transferidoSAP.closedManuallyInSap'] = del;
      patch['transferidoSAP.sapDocumentStatus'] = del;
      patch['transferidoSAP.closedManuallyDetectedAt'] = del;
      patch['transferidoSAP.sapClosureHistory'] = closureHistoryWithRepair(
        data,
        {
          sqDocEntry: candidate.sqDocEntry,
          soDocEntry: linked.docEntry,
          soDocNum: linked.docNum,
          baseLines: linked.baseLines,
        },
        nowIso
      );
      patch['transferidoSAP.sapClosureRepair'] = {
        repairedAt: nowIso,
        reason: 'linked_sap_order',
        sqDocEntry: candidate.sqDocEntry,
        soDocEntry: linked.docEntry,
        soDocNum: linked.docNum,
        baseLines: linked.baseLines,
      };
    }
    tx.update(ref, patch);
    return {
      status: candidate.alreadyClosed && isAutomaticManualClosure(data) ? 'repaired' : 'linked',
    };
  };
  if (typeof deps.fbDb.runTransaction === 'function') return deps.fbDb.runTransaction(apply);
  // Unit-test fallback for the minimal fake DB. Production always has
  // runTransaction; this branch is deliberately conservative and re-reads
  // before updating.
  const snap = await ref.get();
  if (!snap.exists) return { status: 'gone' };
  const data = snap.data() || {};
  /** @type {Record<string, any>} */
  const patch = {
    'transferidoSAP.orderDocEntry': linked.docEntry,
    'transferidoSAP.orderSyncedAt': nowIso,
  };
  if (linked.docNum !== null) patch['transferidoSAP.orderDocNum'] = linked.docNum;
  if (candidate.alreadyClosed && isAutomaticManualClosure(data)) {
    const del = deleteOrNull(deps);
    patch.closedAt = del;
    patch.closedReason = del;
    patch.closedBy = del;
    patch['transferidoSAP.closedManuallyInSap'] = del;
    patch['transferidoSAP.sapDocumentStatus'] = del;
    patch['transferidoSAP.closedManuallyDetectedAt'] = del;
    patch['transferidoSAP.sapClosureHistory'] = closureHistoryWithRepair(
      data,
      {
        sqDocEntry: candidate.sqDocEntry,
        soDocEntry: linked.docEntry,
        soDocNum: linked.docNum,
        baseLines: linked.baseLines,
      },
      nowIso
    );
    patch['transferidoSAP.sapClosureRepair'] = {
      repairedAt: nowIso,
      reason: 'linked_sap_order',
      sqDocEntry: candidate.sqDocEntry,
      soDocEntry: linked.docEntry,
      soDocNum: linked.docNum,
      baseLines: linked.baseLines,
    };
  }
  await ref.update(patch);
  return {
    status: candidate.alreadyClosed && isAutomaticManualClosure(data) ? 'repaired' : 'linked',
  };
}

async function persistManualClosure(
  /** @type {any} */ deps,
  /** @type {any} */ candidate,
  /** @type {string} */ nowIso
) {
  const ref = deps.fbDb.doc(`pedidos/${candidate.id}`);
  const apply = async (/** @type {any} */ tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const data = snap.data() || {};
    if (data.closedAt) return false;
    const existingTsap = data.transferidoSAP || {};
    tx.update(ref, {
      closedAt: nowIso,
      closedReason: AUTO_CLOSURE_REASON,
      closedBy: AUTO_CLOSURE_BY,
      transferidoSAP: {
        ...existingTsap,
        closedManuallyInSap: true,
        sapDocumentStatus: 'bost_Close',
        closedManuallyDetectedAt: nowIso,
      },
    });
    return true;
  };
  if (typeof deps.fbDb.runTransaction === 'function') return deps.fbDb.runTransaction(apply);
  const snap = await ref.get();
  if (!snap.exists || snap.data().closedAt) return false;
  const existingTsap = snap.data().transferidoSAP || {};
  await ref.update({
    closedAt: nowIso,
    closedReason: AUTO_CLOSURE_REASON,
    closedBy: AUTO_CLOSURE_BY,
    transferidoSAP: {
      ...existingTsap,
      closedManuallyInSap: true,
      sapDocumentStatus: 'bost_Close',
      closedManuallyDetectedAt: nowIso,
    },
  });
  return true;
}

/**
 * Enum SQs cerradas manualmente en SAP (paginado desc por DocEntry).
 * Retorna Set<docEntry> con las que están bost_Close + Cancelled=tNO.
 *
 * SL default page size = 20 (los $top>20 son ignorados por esta company).
 * Paginamos con $skip hasta cubrir `closedLookahead`.
 *
 * @param {import('./sap-sl-client.js').SapSession} session
 * @param {SyncQuotationClosuresDeps} deps
 * @param {number} closedLookahead
 * @returns {Promise<{ok: true, closedSet: Set<number>, scanned: number} | {ok: false, error: string}>}
 */
export async function fetchClosedQuotations(session, deps, closedLookahead) {
  const PAGE_SIZE = 20;
  /** @type {Set<number>} */
  const closedSet = new Set();
  let scanned = 0;
  const filter = "DocumentStatus eq 'bost_Close' and Cancelled eq 'tNO'";
  for (let skip = 0; skip < closedLookahead; skip += PAGE_SIZE) {
    const endpoint =
      '/b1s/v1/Quotations' +
      `?$filter=${encodeURIComponent(filter)}` +
      `&$select=${encodeURIComponent('DocEntry,DocumentStatus,Cancelled')}` +
      '&$orderby=DocEntry desc' +
      `&$skip=${skip}`;
    let resp;
    try {
      resp = await sapGet(session, endpoint, deps);
    } catch (e) {
      return {
        ok: false,
        error: 'sapGet threw: ' + ((e && /** @type {any} */ (e).message) || String(e)),
      };
    }
    if (resp.status !== 200) {
      return { ok: false, error: `SL Quotations GET status=${resp.status}` };
    }
    const rows = resp.body && Array.isArray(resp.body.value) ? resp.body.value : [];
    if (rows.length === 0) break; // sin más
    scanned += rows.length;
    for (const q of rows) {
      const de = Number(q.DocEntry);
      // Defense in depth: refiltrar client-side por si SL ignora el filter
      // (visto en algunas versiones para fields custom).
      if (
        Number.isFinite(de) &&
        String(q.DocumentStatus) === 'bost_Close' &&
        String(q.Cancelled) !== 'tYES'
      ) {
        closedSet.add(de);
      }
    }
  }
  return { ok: true, closedSet, scanned };
}

/**
 * v1095 (2026-09-29): fetch SQs que YA tienen SO derivada — anti-race guard.
 * Enumera /Orders paginado desc y extrae los BaseEntry cuando BaseType=23
 * (Quotation). Devuelve Set<sqDocEntry> con las SQs que se convirtieron a SO.
 *
 * Precedente SOLEDAD SANCHEZ (SQ 2000241 → SO 20056): el CF cerraba
 * pedidos-app como sap_manual_close cuando la SQ estaba bost_Close, pero
 * bost_Close también dispara cuando la SQ se convierte a SO. Race: el CF
 * corría antes que syncSapOrdersToApp seteara orderDocEntry en el pedido,
 * y cerraba erroneamente. Este guard lo evita.
 *
 * @param {import('./sap-sl-client.js').SapSession} session
 * @param {SyncQuotationClosuresDeps} deps
 * @param {number} closedLookahead
 * @returns {Promise<{ok: true, derivedSqSet: Set<number>, scanned: number} | {ok: false, error: string}>}
 */
export async function fetchQuotationsWithDerivedOrder(session, deps, closedLookahead) {
  const PAGE_SIZE = 20;
  /** @type {Set<number>} */
  const derivedSqSet = new Set();
  let scanned = 0;
  for (let skip = 0; skip < closedLookahead; skip += PAGE_SIZE) {
    const endpoint =
      '/b1s/v1/Orders' +
      `?$select=${encodeURIComponent('DocEntry,DocumentLines')}` +
      '&$orderby=DocEntry desc' +
      `&$skip=${skip}`;
    let resp;
    try {
      resp = await sapGet(session, endpoint, deps);
    } catch (e) {
      return {
        ok: false,
        error: 'sapGet Orders threw: ' + ((e && /** @type {any} */ (e).message) || String(e)),
      };
    }
    if (resp.status !== 200) {
      return { ok: false, error: `SL Orders GET status=${resp.status}` };
    }
    const rows = resp.body && Array.isArray(resp.body.value) ? resp.body.value : [];
    if (rows.length === 0) break;
    scanned += rows.length;
    for (const o of rows) {
      const lines = Array.isArray(o.DocumentLines) ? o.DocumentLines : [];
      for (const l of lines) {
        const baseType = Number(l.BaseType);
        const baseEntry = Number(l.BaseEntry);
        if (baseType === 23 && Number.isFinite(baseEntry) && baseEntry > 0) {
          derivedSqSet.add(baseEntry);
        }
      }
    }
  }
  return { ok: true, derivedSqSet, scanned };
}

/**
 * Handler principal. Se invoca desde un scheduled CF trigger.
 *
 * @param {SyncQuotationClosuresDeps} deps
 * @returns {Promise<SyncQuotationClosuresResult>}
 */
export async function syncSapQuotationClosures(deps) {
  const log = deps.log || (() => {});
  const batchSize = deps.batchSize ?? DEFAULT_BATCH_SIZE;
  const closedLookahead = deps.closedLookahead ?? DEFAULT_CLOSED_LOOKAHEAD;
  const nowFn = deps.now || (() => new Date());

  const candidates = await listCandidatePedidos(deps, batchSize);
  log('[sync-quot-closures] start', { candidates: candidates.length });

  if (candidates.length === 0) {
    return { checked: 0, closedInApp: 0, sapClosedScanned: 0, errors: 0 };
  }

  const session = await sapLogin(deps);
  let closedInApp = 0;
  let sapClosedScanned = 0;
  let errors = 0;
  try {
    const result = await fetchClosedQuotations(session, deps, closedLookahead);
    if (!result.ok) {
      log('[sync-quot-closures] SAP fetch failed', { error: result.error });
      return {
        checked: candidates.length,
        closedInApp: 0,
        sapClosedScanned: 0,
        errors: candidates.length,
      };
    }
    sapClosedScanned = result.scanned;
    const closedSet = result.closedSet;
    log('[sync-quot-closures] SAP scan done', {
      sapClosedScanned,
      candidatesToCheck: candidates.length,
    });

    // Para cada SQ cerrada se resuelve la cadena por DocEntry y línea. La
    // consulta NumAtCard es solamente un índice de candidatos: no alcanza para
    // afirmar que existe una SO ni para afirmar que no existe. Una respuesta
    // fallida, incompleta o ambigua queda en retry; jamás escribe
    // sap_manual_close.
    for (const _c of candidates) {
      const c = /** @type {{id: string, sqDocEntry: number, alreadyClosed?: boolean}} */ (_c);
      if (!closedSet.has(c.sqDocEntry)) continue;
      try {
        const nowIso = nowFn().toISOString();
        const classification = await classifyClosedQuotation(session, deps, c);
        if (classification.status === 'retry') {
          errors++;
          log('[sync-quot-closures] evidence incomplete; retry', {
            pedidoId: c.id,
            sqDocEntry: c.sqDocEntry,
            reason: classification.error,
          });
          continue;
        }
        if (classification.status === 'linked') {
          const persisted = await persistLinkedOrder(deps, c, classification.order, nowIso);
          log('[sync-quot-closures] linked order verified', {
            pedidoId: c.id,
            sqDocEntry: c.sqDocEntry,
            soDocEntry: classification.order.docEntry,
            soDocNum: classification.order.docNum,
            repaired: persisted.status === 'repaired',
          });
          continue;
        }
        // Una SQ ya cerrada que no expone ningún documento posterior en una
        // respuesta completa sí es un cierre manual legítimo. Los documentos
        // ya cerrados por el mismo motivo se dejan intactos (idempotencia).
        if (c.alreadyClosed) continue;
        if (await persistManualClosure(deps, c, nowIso)) {
          closedInApp++;
          log('[sync-quot-closures] closed', { pedidoId: c.id, sqDocEntry: c.sqDocEntry });
        }
      } catch (e) {
        errors++;
        log('[sync-quot-closures] classification/update fail', {
          pedidoId: c.id,
          sqDocEntry: c.sqDocEntry,
          err: e && /** @type {any} */ (e).message ? /** @type {any} */ (e).message : String(e),
        });
      }
    }
  } finally {
    try {
      await sapLogout(session, deps);
    } catch {
      /* swallow */
    }
  }

  log('[sync-quot-closures] done', {
    checked: candidates.length,
    closedInApp,
    sapClosedScanned,
    errors,
  });
  return { checked: candidates.length, closedInApp, sapClosedScanned, errors };
}
