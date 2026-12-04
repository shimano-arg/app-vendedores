// @ts-check
/**
 * Conciliación dirigida y read-only de una oferta SAP contra una orden y sus
 * facturas. Este módulo no conoce Firestore ni hace llamadas de red: recibe
 * snapshots exportados y devuelve una vista previa. Sirve para revisar un
 * pedido puntual (por ejemplo #840) sin reiniciar cursores ni ejecutar bajas.
 */

const BASE_TYPE_QUOTATION = 23;
const BASE_TYPE_ORDER = 17;

/** @param {any} value @param {string} label */
function positiveDocEntry(value, label) {
  const docEntry = Number(value);
  if (!Number.isInteger(docEntry) || docEntry <= 0) {
    throw new Error(`${label} requiere DocEntry entero positivo`);
  }
  return docEntry;
}

/** @param {any} document */
function isCancelled(document) {
  return String(document?.Cancelled ?? document?.Canceled ?? '') === 'tYES';
}

/** @param {any} line @param {number} fallback */
function lineNumber(line, fallback) {
  const value = Number(line?.LineNum);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

/**
 * @typedef {Object} PreviewInput
 * @property {string} [pedidoId]
 * @property {any} pedido
 * @property {any} quotation
 * @property {any} order
 * @property {any[]} invoices
 */

/**
 * Verifica la cadena Oferta -> Orden -> Factura y simula el resultado de la
 * conciliación. No usa cliente, fecha o importe como vínculo.
 *
 * @param {PreviewInput} input
 * @returns {any}
 */
export function buildSapQuotationReconciliationPreview(input) {
  const pedido = input?.pedido || {};
  const quotation = input?.quotation || {};
  const order = input?.order || {};
  const invoices = Array.isArray(input?.invoices) ? input.invoices : [];

  const quotationDocEntry = positiveDocEntry(quotation.DocEntry, 'quotation');
  const pedidoQuotationDocEntry = positiveDocEntry(
    pedido.transferidoSAP?.docEntry,
    'pedido.transferidoSAP.docEntry'
  );
  if (pedidoQuotationDocEntry !== quotationDocEntry) {
    throw new Error(
      `pedido y quotation no coinciden por DocEntry (${pedidoQuotationDocEntry} != ${quotationDocEntry})`
    );
  }
  if (String(quotation.DocumentStatus) !== 'bost_Close' || isCancelled(quotation)) {
    throw new Error('quotation no está cerrada y vigente en SAP');
  }

  /** @type {any[]} */
  const quotationLines = Array.isArray(quotation.DocumentLines) ? quotation.DocumentLines : [];
  const quotationLineNumbers = new Set(
    quotationLines.map((/** @type {any} */ line, /** @type {number} */ index) =>
      lineNumber(line, index)
    )
  );
  const orderDocEntry = positiveDocEntry(order.DocEntry, 'order');
  /** @type {any[]} */
  const orderLines = Array.isArray(order.DocumentLines) ? order.DocumentLines : [];
  const linkedOrderLines = orderLines
    .map((/** @type {any} */ line, /** @type {number} */ index) => ({
      line,
      index,
      lineNum: lineNumber(line, index),
    }))
    .filter(
      (/** @type {{line: any}} */ { line }) =>
        Number(line?.BaseType) === BASE_TYPE_QUOTATION &&
        Number(line?.BaseEntry) === quotationDocEntry &&
        quotationLineNumbers.has(Number(line?.BaseLine))
    );
  if (!linkedOrderLines.length) {
    throw new Error('order no tiene líneas BaseType=23/BaseEntry/BaseLine verificables');
  }

  const uniqueInvoices = new Map();
  for (const invoice of invoices) {
    if (isCancelled(invoice)) continue;
    const invoiceDocEntry = positiveDocEntry(invoice.DocEntry, 'invoice');
    if (!uniqueInvoices.has(invoiceDocEntry)) uniqueInvoices.set(invoiceDocEntry, invoice);
  }

  /** @type {Map<number, number>} */
  const invoicedByOrderLine = new Map();
  for (const invoice of uniqueInvoices.values()) {
    for (const line of Array.isArray(invoice.DocumentLines) ? invoice.DocumentLines : []) {
      if (Number(line?.BaseType) !== BASE_TYPE_ORDER) continue;
      if (Number(line?.BaseEntry) !== orderDocEntry) continue;
      const orderLineNum = Number(line?.BaseLine);
      if (
        !linkedOrderLines.some(
          (/** @type {{lineNum: number}} */ { lineNum }) => lineNum === orderLineNum
        )
      )
        continue;
      const qty = Number(line?.Quantity) || 0;
      if (qty <= 0) continue;
      invoicedByOrderLine.set(orderLineNum, (invoicedByOrderLine.get(orderLineNum) || 0) + qty);
    }
  }

  /** @type {any[]} */
  const appLines = Array.isArray(pedido.lines)
    ? pedido.lines
    : Array.isArray(pedido.items)
      ? pedido.items
      : [];
  const usedAppIndexes = new Set();
  const lines = linkedOrderLines.map(
    (/** @type {{line: any, lineNum: number}} */ { line, lineNum }) => {
      const itemCode = String(line?.ItemCode || line?.itemCode || '').toUpperCase();
      const appIndex = appLines.findIndex(
        (/** @type {any} */ appLine, /** @type {number} */ index) =>
          !usedAppIndexes.has(index) &&
          String(appLine?.code || appLine?.ItemCode || '').toUpperCase() === itemCode
      );
      if (appIndex >= 0) usedAppIndexes.add(appIndex);
      const appLine = appIndex >= 0 ? appLines[appIndex] : {};
      const qty = Number(appLine.qty) || 0;
      const qtyInvoicedBefore = Number(appLine.qtyInvoiced) || 0;
      const qtyCancelled = Number(appLine.qtyCancelled) || 0;
      const qtyRecycled = Number(appLine.qtyRecycled) || 0;
      const qtyOpenBefore = Math.max(qty - qtyInvoicedBefore - qtyCancelled - qtyRecycled, 0);
      const invoiceQty = Math.min(invoicedByOrderLine.get(lineNum) || 0, qtyOpenBefore);
      const qtyInvoicedAfter = qtyInvoicedBefore + invoiceQty;
      const qtyOpenAfter = Math.max(qty - qtyInvoicedAfter - qtyCancelled - qtyRecycled, 0);
      return {
        id: appLine.id ?? appIndex,
        appLineFound: appIndex >= 0,
        sku: itemCode,
        before: {
          state: appLine.state || null,
          qty,
          qtyInvoiced: qtyInvoicedBefore,
          qtyOpen: qtyOpenBefore,
        },
        invoiceQty,
        after: {
          state: qtyOpenAfter <= 0 ? 'invoiced' : appLine.state || null,
          qty,
          qtyInvoiced: qtyInvoicedAfter,
          qtyOpen: qtyOpenAfter,
        },
        sap: {
          quotationLine: Number(line?.BaseLine),
          orderLine: lineNum,
        },
      };
    }
  );

  const fullyInvoiced =
    lines.length > 0 && lines.every((line) => line.appLineFound && line.after.qtyOpen <= 0);
  const autoManualClosure =
    pedido.closedReason === 'sap_manual_close' &&
    pedido.closedBy === 'cf-auto/syncSapQuotationClosures' &&
    pedido.transferidoSAP?.closedManuallyInSap === true;
  const beforeClosure = {
    closedAt: pedido.closedAt || null,
    closedReason: pedido.closedReason || null,
    closedBy: pedido.closedBy || null,
  };
  const afterClosure = fullyInvoiced
    ? { closedAt: 'would-set-now', closedReason: 'all_invoiced', closedBy: null }
    : autoManualClosure
      ? { closedAt: null, closedReason: null, closedBy: null }
      : beforeClosure;

  return {
    dryRun: true,
    pedidoId: input?.pedidoId || null,
    chain: {
      quotationDocEntry,
      orderDocEntry,
      invoiceDocEntries: [...uniqueInvoices.keys()],
      cancelledInvoiceDocEntries: invoices
        .filter(isCancelled)
        .map((invoice) => Number(invoice.DocEntry))
        .filter((docEntry) => Number.isInteger(docEntry) && docEntry > 0),
    },
    lines,
    before: { closure: beforeClosure },
    after: {
      closure: afterClosure,
      plannerStatus: fullyInvoiced ? 'Facturado' : 'Pendiente de facturar',
      manualClosureRemoved: autoManualClosure,
      historyPreserved: autoManualClosure,
    },
    verification: {
      linkedBy: 'DocEntry/BaseType/BaseEntry/BaseLine',
      duplicateInvoicesIgnored: invoices.length - uniqueInvoices.size,
      cancelledInvoicesIgnored: invoices.filter(isCancelled).length,
    },
  };
}
