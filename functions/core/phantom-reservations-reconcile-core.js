// @ts-check
/**
 * Conciliación read-only de reservas de stock de App Vendedores LEGACY.
 *
 * Este módulo no lee Firestore, SAP ni escribe datos. Recibe snapshots ya
 * cargados y devuelve filas auditables. Es deliberadamente conservador:
 * una diferencia sin evidencia verificable nunca se convierte en una baja.
 */

export const RESERVATION_WAREHOUSE = 11;
export const LOOKBACK_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** @param {any} value */
export function toMillisSafe(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'object') {
    if (typeof value.toMillis === 'function') {
      try {
        const ms = value.toMillis();
        return Number.isFinite(ms) ? ms : null;
      } catch (_) {
        return null;
      }
    }
    if (typeof value.seconds === 'number') {
      const ns = typeof value.nanoseconds === 'number' ? value.nanoseconds : 0;
      return value.seconds * 1000 + ns / 1e6;
    }
  }
  return null;
}

/** @param {any} value */
export function normalizeSku(value) {
  return String(value || '')
    .trim()
    .toUpperCase();
}

/** @param {any} value */
function finiteQty(value) {
  const qty = Number(value);
  return Number.isFinite(qty) && qty > 0 ? qty : 0;
}

/** @param {any} value */
function parseObject(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

/** @param {any} value @param {string} [_key] @returns {Record<string, number>} */
function numericMap(value, _key) {
  /** @type {Record<string, any>} */
  const raw = parseObject(value);
  /** @type {Record<string, number>} */
  const out = {};
  for (const [skuRaw, qtyRaw] of Object.entries(raw)) {
    const sku = normalizeSku(skuRaw);
    const qty = Number(qtyRaw);
    if (sku && Number.isFinite(qty) && qty >= 0) out[sku] = qty;
  }
  return out;
}

/** @param {any} value */
function isFalseReservationFlag(value) {
  return value === false || value === 0;
}

/**
 * @typedef {Object} ReservationLineRow
 * @property {string} pedidoId
 * @property {string} lineId
 * @property {number} lineIndex
 * @property {string} orderNumber
 * @property {string} clientName
 * @property {string} cardCode
 * @property {string} sku
 * @property {number} deposito
 * @property {'ASIG'|'confirmed'} estadoApp
 * @property {number} unidadesAsignadas
 * @property {number} qtyOpen
 * @property {number} qtyOriginal
 * @property {number} qtyInvoiced
 * @property {number} qtyCancelled
 * @property {string|null} closedAt
 * @property {string|null} confirmedAt
 * @property {string|null} asigAt
 * @property {number|null} quotationDocEntry
 * @property {number|null} orderDocEntry
 * @property {'active'|'closed_last_90d'} scope
 * @property {boolean} appReservation
 * @property {string} reservationReason
 */

/**
 * Convierte pedidos en filas auditables. Los pedidos eliminados no pueden
 * reconstruirse desde Firestore; el caller debe agregarlos desde logs o
 * backups como filas `sin_evidencia`.
 *
 * @param {{pedidos?: any[], nowMs?: number, lookbackDays?: number, lineReservesStock?: Function}} input
 * @returns {ReservationLineRow[]}
 */
export function buildReservationLineRows(input) {
  /** @type {any[]} */
  const pedidos = Array.isArray(input?.pedidos) ? input.pedidos : [];
  const nowMs = typeof input?.nowMs === 'number' ? input.nowMs : Date.now();
  const lookbackDays = Number(input?.lookbackDays) || LOOKBACK_DAYS;
  const cutoffMs = nowMs - lookbackDays * DAY_MS;
  const lineReservesStock =
    typeof input?.lineReservesStock === 'function' ? input.lineReservesStock : () => false;
  /** @type {ReservationLineRow[]} */
  const rows = [];

  for (const pedido of pedidos) {
    if (!pedido) continue;
    const closedAtMs = toMillisSafe(pedido.closedAt);
    const isActive = pedido.closedAt == null;
    const inHistory = closedAtMs !== null && closedAtMs >= cutoffMs;
    if (!isActive && !inHistory) continue;

    const pedidoId = String(pedido._fsId || pedido.id || '').trim();
    const transfer = pedido.transferidoSAP || {};
    const quotationDocEntry = Number.isInteger(Number(transfer.docEntry))
      ? Number(transfer.docEntry)
      : null;
    const orderDocEntry = Number.isInteger(Number(transfer.orderDocEntry))
      ? Number(transfer.orderDocEntry)
      : null;
    const lines = Array.isArray(pedido.lines) ? pedido.lines : [];
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      const line = lines[lineIndex];
      if (!line || (line.state !== 'ASIG' && line.state !== 'confirmed')) continue;
      const sku = normalizeSku(line.code);
      if (!sku) continue;
      const qtyOpen = finiteQty(line.qtyOpen);
      const qtyOriginal = finiteQty(line.qty);
      const qtyInvoiced = finiteQty(line.qtyInvoiced);
      const qtyCancelled = finiteQty(line.qtyCancelled);
      const deposito = line.enTransito === true ? 12 : RESERVATION_WAREHOUSE;
      const appReservation =
        isActive &&
        deposito === RESERVATION_WAREHOUSE &&
        qtyOpen > 0 &&
        !isFalseReservationFlag(line.asigReserva) &&
        lineReservesStock(line, nowMs, pedido) === true;
      let reservationReason = 'línea no vigente para reservar';
      if (deposito !== RESERVATION_WAREHOUSE) reservationReason = 'tránsito dep. 12';
      else if (!isActive) reservationReason = 'pedido cerrado dentro de ventana';
      else if (qtyOpen <= 0) reservationReason = 'sin unidades abiertas';
      else if (isFalseReservationFlag(line.asigReserva)) reservationReason = 'reserva desactivada';
      else if (orderDocEntry !== null && line.state === 'confirmed') {
        reservationReason = 'Sales Order SAP vinculada; SAP respalda el stock';
      } else if (appReservation) reservationReason = 'reserva vigente de la app';

      rows.push({
        pedidoId,
        lineId: `${pedidoId}:${lineIndex}`,
        lineIndex,
        orderNumber: String(pedido.orderNumber || ''),
        clientName: String(pedido.clientName || ''),
        cardCode: String(pedido.clientCardCode || ''),
        sku,
        deposito,
        estadoApp: line.state,
        unidadesAsignadas: qtyOpen,
        qtyOpen,
        qtyOriginal,
        qtyInvoiced,
        qtyCancelled,
        closedAt: pedido.closedAt == null ? null : String(pedido.closedAt),
        confirmedAt: pedido.confirmedAt == null ? null : String(pedido.confirmedAt),
        asigAt: line.asigAt == null ? null : String(line.asigAt),
        quotationDocEntry,
        orderDocEntry,
        scope: isActive ? 'active' : 'closed_last_90d',
        appReservation,
        reservationReason,
      });
    }
  }
  return rows;
}

/**
 * @param {ReservationLineRow[]} rows
 * @returns {Record<string, {confirmed:number, asig:number, total:number}>}
 */
export function aggregateLiveReservations(rows) {
  /** @type {Record<string, {confirmed:number, asig:number, total:number}>} */
  const out = {};
  for (const row of rows || []) {
    if (!row.appReservation || row.deposito !== RESERVATION_WAREHOUSE) continue;
    const bucket = out[row.sku] || { confirmed: 0, asig: 0, total: 0 };
    if (row.estadoApp === 'confirmed') bucket.confirmed += row.unidadesAsignadas;
    if (row.estadoApp === 'ASIG') bucket.asig += row.unidadesAsignadas;
    bucket.total = bucket.confirmed + bucket.asig;
    out[row.sku] = bucket;
  }
  return out;
}

/**
 * Agrega ASIG vivas por SKU y CardCode para detectar claves viejas en
 * `stock_snapshot/{SKU}.asignadas.byClient`. Una clave de snapshot sin línea
 * ASIG equivalente no se libera: queda como candidato o sin evidencia.
 *
 * @param {ReservationLineRow[]} rows
 * @returns {Record<string, Record<string, number>>}
 */
export function aggregateLiveReservationsByClient(rows) {
  /** @type {Record<string, Record<string, number>>} */
  const out = {};
  for (const row of rows || []) {
    if (!row.appReservation || row.deposito !== RESERVATION_WAREHOUSE || row.estadoApp !== 'ASIG')
      continue;
    const cardCode = String(row.cardCode || '')
      .trim()
      .toUpperCase();
    const byClient = out[row.sku] || {};
    byClient[cardCode] = (byClient[cardCode] || 0) + row.unidadesAsignadas;
    out[row.sku] = byClient;
  }
  return out;
}

/**
 * @typedef {Object} PerSkuSnapshotRow
 * @property {string} sku
 * @property {string} cardCode
 * @property {number} snapshotUnits
 * @property {number} liveUnits
 * @property {number} excedente
 * @property {'ok'|'candidato_fantasma'|'sin_evidencia'} classification
 * @property {string} motivo
 */

/**
 * @param {{perSkuSnapshots?:Record<string, any>, liveByClient?:Record<string, Record<string, number>>, sapEvidenceComplete?:boolean, snapshotComplete?:boolean}} input
 * @returns {PerSkuSnapshotRow[]}
 */
export function reconcilePerSkuAssignments(input) {
  const snapshots = input?.perSkuSnapshots || {};
  const liveByClient = input?.liveByClient || {};
  /** @type {PerSkuSnapshotRow[]} */
  const rows = [];
  for (const [skuRaw, snapshot] of Object.entries(snapshots)) {
    const sku = normalizeSku(skuRaw);
    const byClient = snapshot?.asignadas?.byClient;
    if (!sku || !byClient || typeof byClient !== 'object') continue;
    const live = liveByClient[sku] || {};
    const cardCodes = new Set([...Object.keys(byClient), ...Object.keys(live)]);
    for (const cardCodeRaw of cardCodes) {
      const cardCode = String(cardCodeRaw || '')
        .trim()
        .toUpperCase();
      const snapshotUnits = Number(byClient[cardCodeRaw]) || 0;
      const liveUnits = Number(live[cardCode]) || 0;
      const excedente = Math.max(0, snapshotUnits - liveUnits);
      let classification = 'ok';
      let motivo = 'snapshot por cliente y líneas ASIG coinciden';
      if (excedente > 0) {
        classification =
          input?.sapEvidenceComplete === true && input?.snapshotComplete !== false
            ? 'candidato_fantasma'
            : 'sin_evidencia';
        motivo =
          input?.sapEvidenceComplete === true && input?.snapshotComplete !== false
            ? 'snapshot asignado por cliente sin línea ASIG viva equivalente; verificar SAP antes de liberar'
            : 'snapshot asignado por cliente sin línea ASIG viva; falta evidencia SAP y no se libera';
      }
      rows.push({
        sku,
        cardCode,
        snapshotUnits,
        liveUnits,
        excedente,
        classification: /** @type {any} */ (classification),
        motivo,
      });
    }
  }
  return rows
    .filter((row) => row.snapshotUnits > 0 || row.liveUnits > 0)
    .sort((a, b) => b.excedente - a.excedente || a.sku.localeCompare(b.sku));
}

/**
 * @param {{stockSnapshot?:any, stockSnapshotApp?:any}} input
 * @returns {{confirmed:Record<string,number>, asig:Record<string,number>, appAsig:Record<string,number>}}
 */
export function extractReservationAggregates(input) {
  const stock = input?.stockSnapshot || {};
  const app = input?.stockSnapshotApp || {};
  return {
    confirmed: numericMap(stock.confirmadasBySku),
    asig: numericMap(stock.asignadasBySku),
    appAsig: numericMap(app.asigBySkuApp),
  };
}

/**
 * @typedef {Object} AggregateReconciliationRow
 * @property {string} sku
 * @property {number|null} fisicoDep11
 * @property {number} snapshotConfirmed
 * @property {number} snapshotAsig
 * @property {number} snapshotAppAsig
 * @property {number} liveConfirmed
 * @property {number} liveAsig
 * @property {number} excedenteConfirmed
 * @property {number} excedenteAsig
 * @property {number} faltanteConfirmed
 * @property {number} faltanteAsig
 * @property {'ok'|'candidato_fantasma'|'sin_evidencia'|'snapshot_atrasado'} classification
 * @property {string} motivo
 */

/**
 * Compara el snapshot contra las líneas vivas. No decide bajas por sí solo:
 * los excedentes quedan como candidatos y requieren evidencia SAP.
 *
 * @param {{live?:Record<string, {confirmed:number,asig:number,total:number}>, aggregates?:ReturnType<typeof extractReservationAggregates>, physicalBySku?:Record<string,number>, sapEvidenceComplete?:boolean, snapshotComplete?:boolean}} input
 * @returns {AggregateReconciliationRow[]}
 */
export function reconcileReservationAggregates(input) {
  const live = input?.live || {};
  const ag = input?.aggregates || { confirmed: {}, asig: {}, appAsig: {} };
  const physical = input?.physicalBySku || {};
  const skus = new Set([
    ...Object.keys(live),
    ...Object.keys(ag.confirmed || {}),
    ...Object.keys(ag.asig || {}),
    ...Object.keys(ag.appAsig || {}),
  ]);
  /** @type {AggregateReconciliationRow[]} */
  const rows = [];
  for (const sku of skus) {
    const liveConfirmed = Number(live[sku]?.confirmed) || 0;
    const liveAsig = Number(live[sku]?.asig) || 0;
    const snapshotConfirmed = Number(ag.confirmed?.[sku]) || 0;
    const snapshotAsig = Number(ag.asig?.[sku]) || 0;
    const snapshotAppAsig = Number(ag.appAsig?.[sku]) || 0;
    const excedenteConfirmed = Math.max(0, snapshotConfirmed - liveConfirmed);
    const excedenteAsig = Math.max(0, Math.max(snapshotAsig, snapshotAppAsig) - liveAsig);
    const faltanteConfirmed = Math.max(0, liveConfirmed - snapshotConfirmed);
    const faltanteAsig = Math.max(0, liveAsig - Math.max(snapshotAsig, snapshotAppAsig));
    const hasExcess = excedenteConfirmed > 0 || excedenteAsig > 0;
    const hasMissing = faltanteConfirmed > 0 || faltanteAsig > 0;
    let classification = 'ok';
    let motivo = 'snapshot y líneas vivas coinciden';
    if (hasExcess) {
      classification =
        input?.sapEvidenceComplete === true && input?.snapshotComplete !== false
          ? 'candidato_fantasma'
          : 'sin_evidencia';
      motivo = hasMissing
        ? 'snapshot tiene excedente y faltante simultáneos; requiere revisión'
        : 'snapshot conserva unidades sin línea viva equivalente; verificar SAP antes de liberar';
    } else if (hasMissing) {
      classification = 'snapshot_atrasado';
      motivo = 'hay líneas vivas que todavía no están reflejadas en el snapshot';
    }
    rows.push({
      sku,
      fisicoDep11: physical[sku] !== undefined ? Number(physical[sku]) || 0 : null,
      snapshotConfirmed,
      snapshotAsig,
      snapshotAppAsig,
      liveConfirmed,
      liveAsig,
      excedenteConfirmed,
      excedenteAsig,
      faltanteConfirmed,
      faltanteAsig,
      classification: /** @type {any} */ (classification),
      motivo,
    });
  }
  return rows.sort((a, b) => {
    const aUnits = a.excedenteConfirmed + a.excedenteAsig;
    const bUnits = b.excedenteConfirmed + b.excedenteAsig;
    return bUnits - aUnits || a.sku.localeCompare(b.sku);
  });
}

/**
 * @typedef {Object} SapEvidence
 * @property {'complete'|'incomplete'|'not_found'|'error'} queryStatus
 * @property {any|null} quotation
 * @property {any|null} order
 * @property {any[]} invoices
 * @property {string|null} error
 */

/** @param {any} doc */
function isCancelledSap(doc) {
  return String(doc?.Cancelled ?? doc?.Canceled ?? '') === 'tYES';
}

/** @param {any} line @param {number} orderDocEntry */
function invoiceQtyForOrder(line, orderDocEntry) {
  if (!line || Number(line.BaseType) !== 17) return 0;
  if (Number(line.BaseEntry) !== orderDocEntry) return 0;
  return finiteQty(line.Quantity);
}

/**
 * Clasifica evidencia por línea. El vínculo válido usa DocEntry y Base*;
 * nunca nombre, fecha ni importe.
 *
 * @param {ReservationLineRow} row
 * @param {SapEvidence|null|undefined} evidence
 * @returns {{classification:string, estadoSap:string, unidadesRespaldadas:number, excedenteConfirmado:number, motivo:string, action:string}}
 */
export function classifyReservationLine(row, evidence) {
  if (row.estadoApp === 'ASIG' && row.appReservation) {
    return {
      classification: 'valida_asig_app',
      estadoSap: 'no requiere evidencia SAP',
      unidadesRespaldadas: row.unidadesAsignadas,
      excedenteConfirmado: 0,
      motivo: 'asignación manual vigente en la app; no se libera en esta conciliación',
      action: 'ninguna (solo lectura)',
    };
  }
  if (!evidence || evidence.queryStatus !== 'complete') {
    return {
      classification: 'sin_evidencia',
      estadoSap: evidence?.queryStatus || 'sin consulta',
      unidadesRespaldadas: 0,
      excedenteConfirmado: 0,
      motivo: evidence?.error || 'consulta SAP incompleta; no se propone liberar',
      action: 'ninguna (solo lectura)',
    };
  }

  const quotation = evidence.quotation;
  const order = evidence.order;
  const validOrder = order && !isCancelledSap(order) && Number(order.DocEntry) > 0;
  const validInvoices = (Array.isArray(evidence.invoices) ? evidence.invoices : []).filter(
    (invoice) => invoice && !isCancelledSap(invoice)
  );
  const orderDocEntry = validOrder ? Number(order.DocEntry) : null;
  let invoiceQty = 0;
  if (orderDocEntry !== null) {
    for (const invoice of validInvoices) {
      for (const line of Array.isArray(invoice.DocumentLines) ? invoice.DocumentLines : []) {
        invoiceQty += invoiceQtyForOrder(line, orderDocEntry);
      }
    }
  }
  const targetQty = row.qtyOriginal || row.qtyOpen || row.unidadesAsignadas;
  if (validOrder) {
    if (invoiceQty > 0 && invoiceQty < targetQty) {
      return {
        classification: 'facturado_parcial',
        estadoSap: 'orden vinculada; factura parcial',
        unidadesRespaldadas: Math.min(invoiceQty, targetQty),
        excedenteConfirmado: 0,
        motivo: 'la orden SAP existe y la factura cubre solo una parte; no liberar automáticamente',
        action: 'ninguna (solo lectura)',
      };
    }
    return {
      classification: 'valida_orden_sap',
      estadoSap:
        invoiceQty >= targetQty && targetQty > 0
          ? 'facturado'
          : 'orden vinculada; factura pendiente',
      unidadesRespaldadas: targetQty,
      excedenteConfirmado: 0,
      motivo: 'Sales Order vinculada por DocEntry/BaseType/BaseEntry/BaseLine',
      action: 'ninguna (solo lectura)',
    };
  }
  const quotationClosed =
    quotation &&
    String(quotation.DocumentStatus || '') === 'bost_Close' &&
    !isCancelledSap(quotation);
  if (quotationClosed && validInvoices.length === 0) {
    return {
      classification: 'candidato_fantasma',
      estadoSap: 'oferta cerrada sin orden ni factura',
      unidadesRespaldadas: 0,
      excedenteConfirmado: row.unidadesAsignadas,
      motivo: 'oferta SAP cerrada y no hay documento posterior verificable',
      action: 'candidato a liberar en dry-run; no escribir',
    };
  }
  if (validInvoices.length > 0 && !validOrder) {
    return {
      classification: 'sin_evidencia',
      estadoSap: 'factura sin Sales Order verificable',
      unidadesRespaldadas: 0,
      excedenteConfirmado: 0,
      motivo: 'factura sin cadena BaseType/BaseEntry completa; requiere revisión',
      action: 'ninguna (solo lectura)',
    };
  }
  return {
    classification: 'sin_evidencia',
    estadoSap: quotation ? 'oferta sin cierre verificable' : 'documentos no encontrados',
    unidadesRespaldadas: 0,
    excedenteConfirmado: 0,
    motivo: 'evidencia SAP insuficiente o ambigua; no se propone liberar',
    action: 'ninguna (solo lectura)',
  };
}

/**
 * @param {{lineRows:ReservationLineRow[], evidenceByLine?:Record<string,SapEvidence>, aggregateRows:AggregateReconciliationRow[], perSkuRows?:PerSkuSnapshotRow[]}} input
 */
export function buildDryRunReport(input) {
  const evidenceByLine = input?.evidenceByLine || {};
  const lineRows = (input?.lineRows || []).map((row) => {
    const c = classifyReservationLine(row, evidenceByLine[row.lineId]);
    return {
      pedido: row.pedidoId || null,
      lineId: row.lineId,
      sku: row.sku,
      deposito: row.deposito,
      estadoApp: row.estadoApp,
      estadoSap: c.estadoSap,
      cliente: row.clientName,
      cardCode: row.cardCode,
      orderNumber: row.orderNumber,
      unidadesAsignadas: row.unidadesAsignadas,
      unidadesRespaldadas: c.unidadesRespaldadas,
      excedenteConfirmado: c.excedenteConfirmado,
      motivo: c.motivo,
      classification: c.classification,
      action: c.action,
      quotationDocEntry: row.quotationDocEntry,
      orderDocEntry: row.orderDocEntry,
      scope: row.scope,
    };
  });
  const aggregateRows = Array.isArray(input?.aggregateRows) ? input.aggregateRows : [];
  const perSkuRows = Array.isArray(input?.perSkuRows) ? input.perSkuRows : [];
  const candidates = lineRows.filter((row) => row.classification === 'candidato_fantasma');
  const noEvidence = lineRows.filter((row) => row.classification === 'sin_evidencia');
  const partial = lineRows.filter((row) => row.classification === 'facturado_parcial');
  const valid = lineRows.filter(
    (row) => row.classification === 'valida_orden_sap' || row.classification === 'valida_asig_app'
  );
  const aggregateCandidates = aggregateRows.filter(
    (row) => row.classification === 'candidato_fantasma'
  );
  const perSkuCandidates = perSkuRows.filter((row) => row.classification === 'candidato_fantasma');
  const perSkuNoEvidence = perSkuRows.filter((row) => row.classification === 'sin_evidencia');
  return {
    generatedAt: new Date().toISOString(),
    dryRun: true,
    warehouse: RESERVATION_WAREHOUSE,
    lookbackDays: LOOKBACK_DAYS,
    rows: lineRows,
    aggregateRows,
    perSkuRows,
    sections: {
      candidatosLiberar: candidates,
      validas: valid,
      facturadasParcial: partial,
      sinEvidencia: noEvidence,
      agregadosSinLinea: aggregateCandidates,
      snapshotPorCliente: perSkuCandidates,
      snapshotPorClienteSinEvidencia: perSkuNoEvidence,
    },
    summary: {
      lineas: lineRows.length,
      candidatos: candidates.length,
      candidatosUnidades: candidates.reduce((s, row) => s + row.excedenteConfirmado, 0),
      validas: valid.length,
      parciales: partial.length,
      sinEvidencia: noEvidence.length,
      skusConAgregadoHuerfano: aggregateCandidates.length,
      snapshotPorClienteCandidatos: perSkuCandidates.length,
      snapshotPorClienteUnidades: perSkuCandidates.reduce((s, row) => s + row.excedente, 0),
      snapshotPorClienteSinEvidencia: perSkuNoEvidence.length,
    },
  };
}
