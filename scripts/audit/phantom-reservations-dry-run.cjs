#!/usr/bin/env node
// @ts-check
/**
 * Conciliación read-only de reservas de stock de App Vendedores LEGACY.
 *
 * El modo por defecto no toca Firestore ni SAP. `--prod` habilita solamente
 * lecturas autorizadas. No existe una opción `--apply`: liberar reservas,
 * cambiar pedidos o activar el ledger quedan fuera de este script.
 *
 * Ejemplos:
 *   node scripts/audit/phantom-reservations-dry-run.cjs
 *   node scripts/audit/phantom-reservations-dry-run.cjs --prod --no-sap --out-dir=C:\\tmp\\reservas
 *   node scripts/audit/phantom-reservations-dry-run.cjs --prod --out-dir=C:\\tmp\\reservas
 */

'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PROJECT = 'app-vendedores-shimano';
const LOOKBACK_DAYS = 90;
const WAREHOUSE = 11;
const SAP_INVOICE_PAGE_SIZE = 100;
const SAP_INVOICE_PAGE_CAP = 200;

function parseArgs(argv) {
  const args = {
    prod: false,
    noSap: false,
    outDir: null,
    now: Date.now(),
  };
  for (const arg of argv) {
    if (arg === '--prod') args.prod = true;
    else if (arg === '--no-sap') args.noSap = true;
    else if (arg === '--apply' || arg.startsWith('--apply=')) {
      throw new Error('Este conciliador es solo dry-run; --apply no está permitido');
    } else if (arg.startsWith('--out-dir=')) args.outDir = arg.slice('--out-dir='.length);
    else if (arg.startsWith('--now=')) {
      const parsed = Date.parse(arg.slice('--now='.length));
      if (!Number.isFinite(parsed)) throw new Error(`--now inválido: ${arg}`);
      args.now = parsed;
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else {
      throw new Error(`Argumento desconocido: ${arg}`);
    }
  }
  return args;
}

function printUsage() {
  console.log(`Uso: node scripts/audit/phantom-reservations-dry-run.cjs [--prod] [--no-sap] --out-dir=DIR\n\nSin --prod solo se muestra la estrategia y no se hace ninguna lectura externa.\n--prod lee Firestore; SAP se consulta si SAP_SL_PASSWORD está presente.\n--no-sap omite SAP y deja todas las filas dependientes de evidencia como sin_evidencia.\nNo existe --apply.`);
}

function toPlain(value) {
  if (value === null || value === undefined) return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (Array.isArray(value)) return value.map(toPlain);
  if (typeof value === 'object') {
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = toPlain(child);
    return out;
  }
  return value;
}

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

function normalizedSku(value) {
  return String(value || '').trim().toUpperCase();
}

function physicalBySku(stock) {
  const breakdown = parseObject(stock && stock.warehouseBreakdown);
  const out = {};
  for (const [skuRaw, warehouses] of Object.entries(breakdown)) {
    const sku = normalizedSku(skuRaw);
    const byWarehouse = warehouses && typeof warehouses === 'object' ? warehouses : {};
    const qty = Number(byWarehouse[String(WAREHOUSE)] ?? byWarehouse[WAREHOUSE]);
    if (sku && Number.isFinite(qty)) out[sku] = qty;
  }
  return out;
}

async function loadDeps() {
  let admin;
  try {
    admin = require('../../functions/node_modules/firebase-admin');
  } catch (error) {
    throw new Error(
      'firebase-admin no está instalado en este checkout. Ejecutar el script en el entorno de functions o instalar las dependencias de functions.'
    );
  }
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
  const db = admin.firestore();
  const core = await import(
    pathToFileURL(path.resolve(__dirname, '../../functions/core/phantom-reservations-reconcile-core.js')).href
  );
  const stockModule = await import(
    pathToFileURL(path.resolve(__dirname, '../../src/pure/stock-realmente-disponible.js')).href
  );
  return { admin, db, core, lineReservesStock: stockModule.lineReservesStock };
}

async function loadFirestore(db) {
  const [stockSnap, appSnap, pedidosSnap, perSkuSnap, deletedLogs] = await Promise.all([
    db.doc('app_config/stock_snapshot').get(),
    db.doc('app_config/stock_snapshot_app').get(),
    db.collection('pedidos').get(),
    db.collection('stock_snapshot').get(),
    loadDeletionLogs(db),
  ]);
  return {
    stock: stockSnap.exists ? toPlain(stockSnap.data() || {}) : {},
    stockApp: appSnap.exists ? toPlain(appSnap.data() || {}) : {},
    pedidos: pedidosSnap.docs.map((doc) => ({ ...toPlain(doc.data() || {}), _fsId: doc.id })),
    perSkuSnapshots: Object.fromEntries(
      perSkuSnap.docs.map((doc) => [normalizedSku(doc.id), toPlain(doc.data() || {})])
    ),
    deletedLogs,
    source: {
      stockSnapshotExists: stockSnap.exists,
      stockSnapshotAppExists: appSnap.exists,
      pedidosRead: pedidosSnap.size,
      perSkuSnapshotsRead: perSkuSnap.size,
    },
  };
}

async function loadDeletionLogs(db) {
  // Estos logs son auxiliares y no se consideran una reconstrucción de un
  // pedido: la línea/SKU/cantidad puede no estar preservada allí.
  const types = ['firestore_doc_deleted', 'pedido_deleted', 'pedido_deleted_from_app'];
  const results = [];
  for (const type of types) {
    try {
      const snap = await db.collection('operations_log').where('type', '==', type).get();
      for (const doc of snap.docs) results.push({ id: doc.id, type, data: toPlain(doc.data() || {}) });
    } catch (_) {
      // Un índice ausente o un tipo inexistente no debe convertir el dry-run en
      // una escritura ni en una hipótesis: se reporta como evidencia limitada.
    }
  }
  return results;
}

function sapConfigFromDoc(data, password) {
  const sl = data && data.serviceLayer ? data.serviceLayer : {};
  return {
    enabled: sl.enabled === true,
    url: sl.url,
    companyDB: sl.companyDB,
    userName: sl.username || sl.userName,
    password,
  };
}

function endpointNextLink(nextLink) {
  if (!nextLink) return null;
  if (nextLink.startsWith('/')) return nextLink;
  const marker = nextLink.indexOf('/b1s/v1/');
  return marker >= 0 ? nextLink.slice(marker) : `/b1s/v1/${nextLink}`;
}

async function createSapReader(db, noSap) {
  const state = { enabled: false, reason: null, session: null, deps: null, invoiceRead: null };
  if (noSap) {
    state.reason = 'SAP omitido por --no-sap';
    return state;
  }
  const password = process.env.SAP_SL_PASSWORD;
  if (!password) {
    state.reason = 'SAP_SL_PASSWORD no está disponible; no se consulta SAP';
    return state;
  }
  const snap = await db.doc('app_config/sap_integration').get();
  const cfg = sapConfigFromDoc(snap.exists ? snap.data() || {} : {}, password);
  if (!cfg.enabled || !cfg.url || !cfg.companyDB || !cfg.userName) {
    state.reason = 'configuración Service Layer incompleta o deshabilitada';
    return state;
  }
  const client = await import(
    pathToFileURL(path.resolve(__dirname, '../../functions/core/sap-sl-client.js')).href
  );
  const deps = { fetch, sapConfig: cfg };
  try {
    const session = await client.sapLogin(deps);
    state.enabled = true;
    state.session = session;
    state.deps = { ...deps, sapGet: client.sapGet, sapLogout: client.sapLogout };
    return state;
  } catch (error) {
    state.reason = `login SAP falló: ${error && error.message ? error.message : String(error)}`;
    return state;
  }
}

async function sapGetJson(reader, endpoint) {
  const response = await reader.deps.sapGet(reader.session, endpoint, reader.deps);
  if (response.status !== 200) throw new Error(`SAP GET status=${response.status}`);
  return response.body;
}

async function fetchExact(reader, entity, docEntry) {
  const select = 'DocEntry,DocNum,DocumentStatus,Cancelled,NumAtCard,DocumentLines';
  return sapGetJson(
    reader,
    `/b1s/v1/${entity}(${Number(docEntry)})?$select=${encodeURIComponent(select)}`
  );
}

async function findOrdersByNumAtCard(reader, pedidoId) {
  const escaped = String(pedidoId).replace(/'/g, "''");
  const endpoint =
    `/b1s/v1/Orders?$filter=${encodeURIComponent(`NumAtCard eq '${escaped}'`)}` +
    `&$select=${encodeURIComponent('DocEntry,DocNum,NumAtCard,DocumentLines')}`;
  const body = await sapGetJson(reader, endpoint);
  if (!body || !Array.isArray(body.value)) throw new Error('Orders NumAtCard sin value completo');
  return body.value;
}

function orderLinksQuote(order, quoteDocEntry, quoteLines) {
  const quoteLineNums = new Set(
    (Array.isArray(quoteLines) ? quoteLines : [])
      .map((line, index) => {
        const n = Number(line && line.LineNum);
        return Number.isFinite(n) ? n : index;
      })
      .filter((n) => Number.isFinite(n))
  );
  const links = [];
  for (const line of Array.isArray(order && order.DocumentLines) ? order.DocumentLines : []) {
    if (Number(line && line.BaseType) !== 23) continue;
    if (Number(line && line.BaseEntry) !== Number(quoteDocEntry)) continue;
    const baseLine = Number(line && line.BaseLine);
    if (!quoteLineNums.has(baseLine)) continue;
    links.push(baseLine);
  }
  return [...new Set(links)];
}

async function fetchInvoices(reader, nowMs) {
  const since = new Date(nowMs - LOOKBACK_DAYS * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const invoices = [];
  let endpoint =
    `/b1s/v1/Invoices?$filter=${encodeURIComponent(`DocDate ge '${since}'`)}` +
    `&$select=${encodeURIComponent('DocEntry,DocNum,DocDate,DocumentStatus,Cancelled,CardCode,DocumentLines')}` +
    `&$orderby=DocEntry&$top=${SAP_INVOICE_PAGE_SIZE}`;
  let pages = 0;
  while (endpoint) {
    if (pages >= SAP_INVOICE_PAGE_CAP) {
      return { complete: false, invoices, pages, error: `límite de ${SAP_INVOICE_PAGE_CAP} páginas alcanzado` };
    }
    const body = await sapGetJson(reader, endpoint);
    if (!body || !Array.isArray(body.value)) {
      return { complete: false, invoices, pages, error: 'Invoices sin value completo' };
    }
    invoices.push(...body.value);
    pages += 1;
    endpoint = endpointNextLink(body['@odata.nextLink'] || body['odata.nextLink']);
  }
  return { complete: true, invoices, pages, error: null };
}

function invoicesForOrder(invoices, orderDocEntry) {
  return (invoices || []).filter((invoice) =>
    !['tYES', 'Y', 'true'].includes(String(invoice && (invoice.Cancelled ?? invoice.Canceled))) &&
    (Array.isArray(invoice && invoice.DocumentLines) ? invoice.DocumentLines : []).some(
      (line) => Number(line && line.BaseType) === 17 && Number(line && line.BaseEntry) === Number(orderDocEntry)
    )
  );
}

async function buildEvidence(reader, rows, nowMs) {
  const evidenceByLine = {};
  const reason = reader.enabled ? null : reader.reason;
  if (!reader.enabled) {
    for (const row of rows) evidenceByLine[row.lineId] = { queryStatus: 'incomplete', quotation: null, order: null, invoices: [], error: reason };
    return { evidenceByLine, meta: { status: 'incomplete', reason, invoices: 0, invoicePages: 0 } };
  }

  let invoiceResult;
  try {
    invoiceResult = await fetchInvoices(reader, nowMs);
  } catch (error) {
    invoiceResult = { complete: false, invoices: [], pages: 0, error: `Invoices query falló: ${error.message || String(error)}` };
  }

  const quoteCache = new Map();
  const orderCache = new Map();
  const candidateCache = new Map();
  for (const row of rows) {
    if (row.estadoApp === 'ASIG' && row.appReservation) continue;
    const quoteDocEntry = Number(row.quotationDocEntry);
    const orderDocEntry = Number(row.orderDocEntry);
    let quotation = null;
    let order = null;
    let queryStatus = invoiceResult.complete ? 'complete' : 'incomplete';
    let error = invoiceResult.error || null;
    let orderCandidates = [];

    try {
      if (Number.isFinite(quoteDocEntry) && quoteDocEntry > 0) {
        if (!quoteCache.has(quoteDocEntry)) quoteCache.set(quoteDocEntry, await fetchExact(reader, 'Quotations', quoteDocEntry));
        quotation = quoteCache.get(quoteDocEntry);
      }
      if (Number.isFinite(orderDocEntry) && orderDocEntry > 0) {
        if (!orderCache.has(orderDocEntry)) orderCache.set(orderDocEntry, await fetchExact(reader, 'Orders', orderDocEntry));
        const candidateOrder = orderCache.get(orderDocEntry);
        if (quotation && orderLinksQuote(candidateOrder, quoteDocEntry, quotation.DocumentLines).length > 0) {
          order = candidateOrder;
        } else if (!quotation) {
          queryStatus = 'incomplete';
          error = error || 'orden indicada sin oferta SAP verificable';
        } else {
          error = error || 'DocEntry de orden no vincula la oferta por BaseType/BaseEntry/BaseLine';
        }
      } else if (quotation && Number.isFinite(quoteDocEntry) && quoteDocEntry > 0) {
        if (!candidateCache.has(row.pedidoId)) candidateCache.set(row.pedidoId, await findOrdersByNumAtCard(reader, row.pedidoId));
        orderCandidates = candidateCache.get(row.pedidoId);
        const linked = [];
        for (const candidate of orderCandidates) {
          const candidateEntry = Number(candidate && candidate.DocEntry);
          if (!Number.isFinite(candidateEntry) || candidateEntry <= 0) continue;
          let candidateDetail = candidate;
          if (!Array.isArray(candidateDetail.DocumentLines)) {
            if (!orderCache.has(candidateEntry)) orderCache.set(candidateEntry, await fetchExact(reader, 'Orders', candidateEntry));
            candidateDetail = orderCache.get(candidateEntry);
          }
          if (orderLinksQuote(candidateDetail, quoteDocEntry, quotation.DocumentLines).length > 0) {
            linked.push(candidateDetail);
          }
        }
        if (linked.length === 1) order = linked[0];
        else if (linked.length > 1) {
          queryStatus = 'incomplete';
          error = error || 'múltiples órdenes vinculadas por Base*';
        } else if (orderCandidates.length > 0) {
          queryStatus = 'incomplete';
          error = error || 'candidatos por NumAtCard sin vínculo Base* verificable';
        } else if (quotation.DocumentLines.some((line) => !line || line.TargetType == null)) {
          queryStatus = 'incomplete';
          error = error || 'oferta sin TargetType y sin orden verificable; reintentar';
        }
      } else {
        queryStatus = 'incomplete';
        error = error || 'no hay DocEntry de oferta para verificar la cadena SAP';
      }
    } catch (queryError) {
      queryStatus = 'incomplete';
      error = error || `consulta SAP incompleta: ${queryError.message || String(queryError)}`;
    }

    evidenceByLine[row.lineId] = {
      queryStatus,
      quotation,
      order,
      invoices: order ? invoicesForOrder(invoiceResult.invoices, order.DocEntry) : [],
      error,
      orderCandidatesCount: orderCandidates.length,
    };
  }
  return {
    evidenceByLine,
    meta: {
      status: invoiceResult.complete ? 'complete' : 'incomplete',
      reason: invoiceResult.error || null,
      invoices: invoiceResult.invoices.length,
      invoicePages: invoiceResult.pages,
    },
  };
}

function mdCell(value) {
  return String(value ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');
}

function markdownReport(report, meta) {
  const lines = [
    '# Conciliación de reservas fantasma (dry-run)',
    '',
    `Generado: ${report.generatedAt}`,
    `Alcance: reservas activas y pedidos cerrados en los últimos ${report.lookbackDays} días; depósito ${report.warehouse}; solo lectura.`,
    `SAP: ${meta.sapStatus}${meta.sapReason ? ` (${meta.sapReason})` : ''}.`,
    `Firestore: ${meta.firestoreStatus}.`,
    `Completitud de snapshot: ${meta.snapshotComplete ? 'confirmada' : 'no confirmada'} (${meta.snapshotCompletenessReason}).`,
    '',
    'No se modificaron Firestore, SAP, stock, backorder ni pedidos. No se habilitó el ledger.',
    '',
    '## Resumen',
    '',
    '| Métrica | Cantidad |',
    '| --- | ---: |',
    `| Líneas revisadas | ${report.summary.lineas} |`,
    `| Candidatas a liberar (sujetas a verificación SAP) | ${report.summary.candidatos} |`,
    `| Unidades candidatas | ${report.summary.candidatosUnidades} |`,
    `| Válidas (orden SAP vinculada o ASIG vigente) | ${report.summary.validas} |`,
    `| Facturadas parcial | ${report.summary.parciales} |`,
    `| Sin evidencia / no liberar | ${report.summary.sinEvidencia} |`,
    `| SKUs con agregado sin línea viva | ${report.summary.skusConAgregadoHuerfano} |`,
    `| Claves de Stock Asignado sin línea ASIG viva | ${report.summary.snapshotPorClienteCandidatos} |`,
    `| Unidades en esas claves candidatas | ${report.summary.snapshotPorClienteUnidades} |`,
    '',
    '## Candidatas a reserva fantasma',
    '',
    'Estas filas requieren autorización posterior y una segunda validación antes de cualquier baja. El dry-run no libera.',
    '',
    '| Pedido | Línea | SKU | Depósito | Unidades asignadas | Respaldadas | Excedente confirmado | Estado SAP | Motivo |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |',
  ];
  for (const row of report.sections.candidatosLiberar) {
    lines.push(`| ${mdCell(row.pedido)} | ${mdCell(row.lineId)} | ${mdCell(row.sku)} | ${row.deposito} | ${row.unidadesAsignadas} | ${row.unidadesRespaldadas} | ${row.excedenteConfirmado} | ${mdCell(row.estadoSap)} | ${mdCell(row.motivo)} |`);
  }
  if (!report.sections.candidatosLiberar.length) lines.push('| — | — | — | — | 0 | 0 | 0 | — | Sin candidatas con evidencia completa |');
  lines.push('', '## Facturadas parcial', '', 'No se propone ninguna liberación automática.', '', '| Pedido | Línea | SKU | Unidades asignadas | Respaldadas | Estado SAP | Motivo |', '| --- | --- | --- | ---: | ---: | --- | --- |');
  for (const row of report.sections.facturadasParcial) lines.push(`| ${mdCell(row.pedido)} | ${mdCell(row.lineId)} | ${mdCell(row.sku)} | ${row.unidadesAsignadas} | ${row.unidadesRespaldadas} | ${mdCell(row.estadoSap)} | ${mdCell(row.motivo)} |`);
  if (!report.sections.facturadasParcial.length) lines.push('| — | — | — | 0 | 0 | — | Ninguna |');
  lines.push('', '## Sin evidencia / no liberar', '', '| Pedido | Línea | SKU | Estado SAP | Motivo |', '| --- | --- | --- | --- | --- |');
  for (const row of report.sections.sinEvidencia) lines.push(`| ${mdCell(row.pedido)} | ${mdCell(row.lineId)} | ${mdCell(row.sku)} | ${mdCell(row.estadoSap)} | ${mdCell(row.motivo)} |`);
  if (!report.sections.sinEvidencia.length) lines.push('| — | — | — | — | Ninguna |');
  lines.push('', '## Agregados sin línea viva', '', 'Un agregado sin línea viva puede ser una reserva fantasma, pero también puede ser un snapshot atrasado o un pedido eliminado sin trazabilidad. No se libera sin evidencia SAP y sin una segunda lectura de Firestore.', '', '| SKU | Depósito | Snapshot confirmado | Snapshot ASIG | Snapshot App ASIG | Línea viva confirmada | Línea viva ASIG | Clasificación | Motivo |', '| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |');
  for (const row of report.sections.agregadosSinLinea) lines.push(`| ${mdCell(row.sku)} | ${row.fisicoDep11 ?? 'sin dato'} | ${row.snapshotConfirmed} | ${row.snapshotAsig} | ${row.snapshotAppAsig} | ${row.liveConfirmed} | ${row.liveAsig} | ${mdCell(row.classification)} | ${mdCell(row.motivo)} |`);
  if (!report.sections.agregadosSinLinea.length) lines.push('| — | — | 0 | 0 | 0 | 0 | 0 | — | Ninguno |');
  lines.push('', '## Stock Asignado por cliente sin línea ASIG viva', '', 'Estas claves provienen de `stock_snapshot/{SKU}.asignadas.byClient`. Se comparan con las líneas ASIG vigentes de la app; una diferencia positiva es solo candidata a reserva fantasma y queda sujeta a verificar SAP.', '', '| SKU | CardCode | Snapshot asignado | Línea ASIG viva | Excedente | Clasificación | Motivo |', '| --- | --- | ---: | ---: | ---: | --- | --- |');
  for (const row of report.sections.snapshotPorCliente || []) lines.push(`| ${mdCell(row.sku)} | ${mdCell(row.cardCode)} | ${row.snapshotUnits} | ${row.liveUnits} | ${row.excedente} | ${mdCell(row.classification)} | ${mdCell(row.motivo)} |`);
  if (!(report.sections.snapshotPorCliente || []).length) lines.push('| — | — | 0 | 0 | 0 | — | Ninguna candidata con evidencia completa |');
  lines.push('', '### Claves sin evidencia', '', 'Las siguientes diferencias se muestran, pero no se proponen para liberar porque SAP no fue leído o la evidencia está incompleta.', '', '| SKU | CardCode | Snapshot asignado | Línea ASIG viva | Excedente | Motivo |', '| --- | --- | ---: | ---: | ---: | --- |');
  for (const row of report.sections.snapshotPorClienteSinEvidencia || []) lines.push(`| ${mdCell(row.sku)} | ${mdCell(row.cardCode)} | ${row.snapshotUnits} | ${row.liveUnits} | ${row.excedente} | ${mdCell(row.motivo)} |`);
  if (!(report.sections.snapshotPorClienteSinEvidencia || []).length) lines.push('| — | — | 0 | 0 | 0 | Ninguna |');
  lines.push('', '## Limitaciones y siguiente paso', '', '- Los pedidos eliminados no se reconstruyen desde la colección `pedidos`; los logs de eliminación son auxiliares y no autorizan una baja si no conservan línea, SKU y cantidad.', '- Un `0` de SAP confirmado no equivale a un dato faltante. Si una consulta es incompleta, la fila queda en “sin evidencia / no liberar”.', '- Una orden vinculada valida la reserva aunque la factura esté pendiente. La factura parcial queda separada y no propone liberar unidades.', '- Para aplicar un lote en el futuro: volver a leer el pedido, el snapshot y los documentos SAP dentro de una operación protegida; omitir cualquier fila que haya cambiado y recalcular.');
  return `${lines.join('\n')}\n`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    return;
  }
  if (!args.prod) {
    printUsage();
    console.log('\nModo por defecto: no se consultó Firestore ni SAP.');
    return;
  }
  if (!args.outDir) throw new Error('--out-dir es obligatorio para no dejar datos reales en el repositorio');

  const { db, core, lineReservesStock } = await loadDeps();
  const firestore = await loadFirestore(db);
  const lineRows = core.buildReservationLineRows({
    pedidos: firestore.pedidos,
    nowMs: args.now,
    lookbackDays: LOOKBACK_DAYS,
    lineReservesStock,
  });
  const live = core.aggregateLiveReservations(lineRows);
  const liveByClient = core.aggregateLiveReservationsByClient(lineRows);
  const aggregates = core.extractReservationAggregates({
    stockSnapshot: firestore.stock,
    stockSnapshotApp: firestore.stockApp,
  });
  const physical = physicalBySku(firestore.stock);
  const snapshotComplete =
    firestore.source.stockSnapshotExists &&
    firestore.source.stockSnapshotAppExists &&
    firestore.stock.warehouseBreakdownComplete === true &&
    Boolean(firestore.stock.updatedAt) &&
    Object.keys(physical).length > 0;
  const reader = await createSapReader(db, args.noSap);
  const evidence = await buildEvidence(reader, lineRows, args.now);
  const aggregateRows = core.reconcileReservationAggregates({
    live,
    aggregates,
    physicalBySku: physical,
    sapEvidenceComplete: reader.enabled && evidence.meta.status === 'complete',
    snapshotComplete,
  });
  const perSkuRows = core.reconcilePerSkuAssignments({
    perSkuSnapshots: firestore.perSkuSnapshots,
    liveByClient,
    sapEvidenceComplete: reader.enabled && evidence.meta.status === 'complete',
    snapshotComplete,
  });
  const report = core.buildDryRunReport({
    lineRows,
    evidenceByLine: evidence.evidenceByLine,
    aggregateRows,
    perSkuRows,
  });
  const meta = {
    sapStatus: reader.enabled ? `consultado; ${evidence.meta.invoices} facturas en ${evidence.meta.invoicePages} páginas` : 'no consultado',
    sapReason: reader.enabled ? evidence.meta.reason : reader.reason,
    firestoreStatus: `leídos ${firestore.source.pedidosRead} pedidos y ${firestore.source.perSkuSnapshotsRead} snapshots por SKU; snapshots globales presentes=${firestore.source.stockSnapshotExists && firestore.source.stockSnapshotAppExists}`,
    snapshotComplete,
    snapshotCompletenessReason: snapshotComplete
      ? 'warehouseBreakdownComplete=true, updatedAt y depósito 11 disponibles'
      : 'no se confirmó warehouseBreakdownComplete=true junto con updatedAt y depósito 11; no se habilitan candidatas',
    deletedLogRows: firestore.deletedLogs.length,
  };
  const outDir = path.resolve(args.outDir);
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, 'phantom-reservations-dry-run.json'), JSON.stringify({ report, meta, deletedLogs: firestore.deletedLogs }, null, 2), 'utf8');
  await fs.writeFile(path.join(outDir, 'phantom-reservations-dry-run.md'), markdownReport(report, meta), 'utf8');
  console.log(`Dry-run completo: ${report.summary.lineas} líneas, ${report.summary.candidatos} candidatas, ${report.summary.sinEvidencia} sin evidencia.`);
  console.log(`SAP: ${meta.sapStatus}. Firestore: ${meta.firestoreStatus}.`);
  console.log(`Archivos escritos fuera del repositorio: ${outDir}`);
  if (reader.enabled) await reader.deps.sapLogout(reader.session, reader.deps);
}

main().catch((error) => {
  console.error(`ERROR: ${error && error.message ? error.message : String(error)}`);
  process.exitCode = 1;
});

