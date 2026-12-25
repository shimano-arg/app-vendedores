// @ts-check
/**
 * SHELL (entrypoint del bundle). Post-E3 (code splitting):
 * - Contiene TODOS los dominios que necesitan estar disponibles al login
 *   (listeners Firestore, funciones cross-scope críticas).
 * - Contiene el loader.js + STUBS proxy para chunks lazy.
 * - Los 3 chunks lazy (exports-core, exports-advanced, admin-users) NO se
 *   importan aquí; se cargan on-demand vía window.loadChunk(name) al primer
 *   llamado a cualquier de sus window.foo (que en el shell son stubs proxy).
 */

// Stack S-6 T2 (2026-11-25): capacidades de cache estable + pre-warming
// expuestas al inline para wire en modales Pedido en Espera + Reparto.
// Fuentes: PR #1440 (schedulePrewarm + friends) + PR #1441 (getStockBreakdownCached).
// stock-cache.js importa `getStockBreakdown` del pure, por lo tanto el cache
// delega al mismo breakdown que el resto de la app (equivalencia garantizada).
import {
  buildStockCacheKey,
  clearStockCache,
  getStockBreakdownCached,
  getStockCacheStats,
  STOCK_CACHE_TTL_MS,
} from './domains/stock-cache.js';
import { abrirValidarBackorder } from './domains/validar-backorder.js';
import { crearCargaEspera } from './domains/validar-backorder-cargas.js';
import { crearConfirmacion } from './domains/validar-backorder-confirmar.js';
// E3 (e2b-perf 2026-07-28): loader para chunks lazy.
import { installChunkStubs } from './loader.js';
// §J (v1455 2026-10-25) — Absorción de BO al confirmar. Pure + espejo en functions/core.
import {
  applyAbsorptionsToLines,
  buildBackfillUpdate,
  computeBoAbsorption,
} from './pure/absorb-bo-on-confirm.js';
// Validar backorder al cargar. Pure + espejo en functions/core.
import * as backorderCarga from './pure/backorder-carga.js';
import {
  computeBackorderExportRows,
  formatBackorderFiltrosHeader,
} from './pure/backorder-export-rows.js';
import { computeBackorderRawLines, computeBackorderSkuMap } from './pure/backorder-sku-map.js';
// Tarea L (v1457 2026-10-25): entrada del backorder (filas rojas) + Excel idéntico.
// Espejo en functions/core/bo_entry_logic.js. Textos en l_bo_entry_texts.js.
import {
  computeBoEntryRows,
  findIdenticalOpenOrder,
  isExcelIdenticalToOpenOrder,
  setBoEntryRowResolution,
  unresolvedBoEntryRows,
} from './pure/bo_entry_logic.js';
import { collectAsigRefsForCancel, sumUnitsToFreeOnCancel } from './pure/cpst-cancel-asig-plan.js';
import {
  collectAsigRefsForItemCancel,
  computeRecorteVendedorPlan,
  sumQtyBySku,
} from './pure/cpst-item-cancel-helpers.js';
import { formatAsigHuerfanaAviso, planCpstOrigenes } from './pure/cpst-origenes-plan.js';
import { computeCpstRevertPlan, sumRevertUnits } from './pure/cpst-revert-plan.js';
import { calcClientDiscount } from './pure/discount.js';
import { findSapDuplicateForProvisorio } from './pure/duplicate.js';
// v1534 (2026-11-02): alcance por rol de las exportaciones (auditoría 46, Etapa 1).
import {
  buildExportScope,
  normVendorKey as normExportVendorKey,
  resolvePedidoVendorKey,
  vendorColumnForPedido,
} from './pure/export-scope.js';
import {
  FICHA_CLASIF_LABELS,
  fichaClienteBuyerRow,
  fichaClienteClasifRow,
  fillDashInEmpty,
  findCmDataByCardCode,
  labelForFichaField,
} from './pure/ficha-cliente-labels.js';
import { buildFichaClienteMaster } from './pure/ficha-cliente-master.js';
import {
  isValidSegmentacionValue,
  normalizeSegmentacion,
  SEGMENTACION_FIELD_KEYS,
  SEGMENTACION_FIELDS,
  segmentacionLabel,
} from './pure/ficha-segmentacion.js';
import { passesTypeFilter } from './pure/filters.js';
// R12 §3 (2026-11-30): guard anti-cross-environment para firebaseConfig.
// Previene el bug R11 §6 (bundle con projectId prod servido desde staging host).
import {
  classifyHostname,
  enforceFirebaseEnvGuard,
  evaluateFirebaseEnvGuard,
  DEV_HOSTNAMES as FBG_DEV_HOSTNAMES,
  PROD_HOSTNAMES as FBG_PROD_HOSTNAMES,
  STAGING_HOSTNAMES as FBG_STAGING_HOSTNAMES,
  PROD_PROJECT_ID,
  STAGING_PROJECT_ID,
} from './pure/firebase-env-guard.js';
// v1499 §98 (2026-10-27): política de lectura Firestore server vs cache.
// Fuente única de qué colecciones críticas siempre van a server.
import {
  ALWAYS_SERVER_PATHS,
  getReadOptionsForPath,
  shouldAcceptSnapshot,
  shouldIgnoreCachedSnapshot,
  shouldReadFromServer,
} from './pure/firestore-read-policy.js';
// v1470 (2026-10-26): sanitizador undefined para writes Firestore. Fix bug
// Federico Castelanelli "Function WriteBatch.update() called with invalid
// data. Unsupported field value: undefined (found in document
// revision_waitlist/ZPvU3dOUKtkMeNf1lnq)". Replica el fix v1469 server-side
// pero para el cliente web SDK v8 (compat).
import { isSanitizedPath, stripUndefined } from './pure/firestore-sanitize.js';
import { L_BO_ENTRY_TEXTS } from './pure/l_bo_entry_texts.js';
// v1471 §68 (2026-10-26): mensajes humanos para vendedores. Unica fuente de
// verdad de los textos de error que ven en alert/confirm. Sin códigos, sin
// jerga técnica. Formato: una oración qué pasó + una oración qué hacer.
import {
  formatMensajeConCodigo,
  formatServerErrorAlert,
  getMensajeParaErrorCode,
  getServerErrorCode,
  isRoleRequiredError,
  MENSAJES_VENDEDOR,
  PALABRAS_PROHIBIDAS,
  SERVER_ERROR_CODES_MAPEADOS,
} from './pure/mensajes-vendedor.js';
// Stack S-7 P1-C (v1588 2026-11-25) — pure fn para enforcement pre-confirm de
// versión mínima. Testeable + espejo usable server-side si en el futuro se migra.
import { compareAppVersion, parseAppVersion, shouldForceReload } from './pure/min-version-check.js';
import {
  displayVendorName,
  escapeHtml,
  normalizeSearch,
  normClientName,
  normTitle,
  titleCase,
} from './pure/normalize.js';
// §57 (2026-10-23): un solo lugar para "waitlists abiertas de un cliente" con
// exclusión de la propia waitlist origen. Espejo en functions/core/open-waitlists.js
// usada por commitPedidoCF; test de sincronía en tests/unit/audit/open-waitlists-sync.test.js.
import {
  findOpenWaitlistsForClient as findOpenWaitlistsForClientExcludingSelf,
  formatWaitlistForMessage,
} from './pure/open-waitlists.js';
// Perfil operativo PACHI (2026-10-26): restricciones centralizadas por UID.
import {
  canDeleteOwnWaitlist,
  canRevisionEmailOrUid,
  isHeaderBtnHiddenForPachi,
  isPachiBodyFlagActive,
  isPachiRestricted,
  isSidebarLeftBtnHiddenForPachi,
  PACHI_BLOCKED_OPEN_FNS,
  PACHI_EMAIL,
  PACHI_HIDDEN_HEADER_BTN_IDS,
  PACHI_HIDDEN_SIDEBAR_LEFT_BTN_IDS,
  PACHI_UID,
  PACHI_UIDS,
  PACHI_VENDOR_KEY,
  pachiGuard,
} from './pure/pachi-restrictions.js';
import {
  canViewPanel,
  computeAgeMinutes,
  computeBackorderTotals,
  computeHealthStatus,
  computePedidosBreakdown,
  computeSentryRateSpike,
  computeStrictOverlap,
  filterOpsLogRecent,
  findDeadProvisorios,
  findStuckPendingPedidos,
  formatAgeLabel,
  summarizeCfHealth,
  summarizeCollectionsGrowth,
  summarizeFirestoreQuota,
  summarizeGhActionsStatus,
  summarizeSapSlHealth,
  summarizeSentryStatus,
  summarizeStorageUsage,
} from './pure/panel-metrics.js';
// PR1 (v1474 2026-10-26 §71): parse de fechas tolerante a Timestamp/Date/ISO/number.
// Elimina dependencia del formato persistido. Reportado ORDEN 530 SUSANA ANDRILI
// ("Invalid Date" en tarjeta porque confirmedAt era Timestamp pre-v1473).
import {
  formatFirestoreDate,
  isFirestoreTimestamp,
  parseFirestoreDate,
  pedidoDateForPlanner,
  plannerCutoffIsoForQuery,
  toIsoStringFlexible,
} from './pure/parse-date-flexible.js';
import { reenrichPedidoLine, splitPedidoLine } from './pure/pedido-split.js';
// v1418 §53 (2026-10-22): computeVaASap unifica el "va a SAP" en los 3 lugares
// (modal detalle, Planner card, payload SL). Fixture ORDEN 524 PONTORIERO.
import { computeVaASap, readDiscountPct, sumConfirmedBruto } from './pure/pedido-va-a-sap.js';
import {
  columnBreakdown,
  columnEnteredAt,
  columnStats,
  formatAge,
} from './pure/planner-column-age.js';
// v1520 (2026-10-29) §103: popup "Stock del SKU" muestra TODO lo que resta
// hasta llegar a Libre + fórmula explícita. Reemplaza las 5 líneas de §40.11
// que escondían "Confirmadas sin facturar".
import {
  buildPopupStockSkuLineas,
  renderPopupStockSkuPlainText,
  renderPopupStockSkuPlainTextMultiBlock,
} from './pure/popup-stock-sku-lineas.js';
import {
  buildDepsHash,
  clearPrewarmCache,
  getPrewarmedBreakdown,
  getPrewarmStats,
  cacheKeyFor as prewarmCacheKeyFor,
  schedulePrewarm,
} from './pure/prewarm-stock.js';
import {
  formatProductCatLineParts,
  formatProductDesc,
  hasFullClassification,
} from './pure/product-labels.js';
import { matchSkuFromTitle } from './pure/product-match.js';
import { suggestForSku } from './pure/product-suggestions.js';
import { renderSkeletonRowsPure } from './pure/render-skeleton.js';
import {
  consolidateClientesBO,
  distributeQtyFifo,
  distributeRepartoCliente,
  groupKeyForClienteBO,
} from './pure/reparto-consolidate.js';
// v1505 (2026-10-28): pure fns del nuevo Reparto EXPORT MANUAL + IMPORT.
// Diferente a v1497 §96: aquel es reporte resumen; este arma el template
// editable con 9 columnas (7 visibles + 2 técnicas) y valida el reimport
// contra el estado actual.
import {
  buildRepartoExcelFileName,
  computeRepartoExcelExportRows,
  filterIngresosForExcelExport,
  safeNum as safeNumExcel,
  safeStr as safeStrExcel,
} from './pure/reparto-excel-export-rows.js';
import {
  groupImportMatchesByReparto,
  validateRepartoExcelImport,
} from './pure/reparto-excel-import-validator.js';
// v1497 §96 (2026-10-27): pure fn para armar filas del export Reparto.
// Fuente única + robusta a campos faltantes (cliente sin nombre/localidad, etc).
import {
  computeRepartoExportRows,
  filterIngresosForExport,
  formatRepartoFiltrosHeader,
  safeNum,
  safeStr,
  safeTs,
} from './pure/reparto-export-rows.js';
import { filtroClientesReparto } from './pure/reparto-filtro-cliente.js';
import { redistributeAsigLine } from './pure/reparto-stock-asig.js';
// v1498 §97 (2026-10-27): consolidar clientesBO por cliente+SKU en Reparto.
// Fuente única para evitar filas duplicadas (ej. URQUIOLA + CUDC201XG con
// 2 pedidos distintos aparecía 2 veces; ahora 1 fila con la suma).
import {
  buildVirtualRepartoCards,
  isVirtualIngreso,
  separarIngresosVigentes,
  VIRTUAL_INGRESO_ID_PREFIX,
  VIRTUAL_INGRESO_SOURCE,
} from './pure/reparto-virtual.js';
import { reportCriticalErrorPure } from './pure/report-critical-error.js';
import {
  enrichPayloadWithClientVendor,
  formatAssignedVendorReason,
  masterRowVendor,
  resolveClientVendorFromMaster,
} from './pure/resolve-client-vendor.js';
// PR4 (v1477 2026-10-26 §75): fix "undefined" en Pedidos > Confirmados
// (ORDEN 502 OSVALDO MASERA et al). Pure fn que resuelve desc de línea con
// fallback a catálogo. Usado por UI render + commit-pedido-core server-side.
import {
  buildCatalogDescMapFromProducts,
  hasDesc,
  resolveLineDesc,
  resolveLineDescLive,
} from './pure/resolve-line-desc.js';
// v1484 (2026-10-27): resolver prov/loc de pedidos huérfanos desde
// client_master por cardCode. Usada por renderPendientesList +
// renderConfirmadosList en index.html.
import { resolveOrphanPedidoLocation } from './pure/resolve-orphan-pedido-location.js';
// v1528: disponible por línea en Revisá tu pedido (STOCK ASIGNADO usa utilizable del cliente).
import { dispParaLineaReview } from './pure/review-disp-linea.js';
// v1416 §42.2 (2026-10-22): guard "Revisá tu pedido" ofrece unificación en vez
// de bloqueo seco. Reusa helpers §42 (findOpenWaitlistsForClient) + pure helpers
// propios de merge (mergeWaitlistIntoOrderLines, buildUnifiedAtReviewUpdate,
// formatUnifyConfirmMessage).
import {
  buildUnifiedAtReviewUpdate,
  formatUnifyConfirmMessage,
  mergeWaitlistIntoOrderLines,
} from './pure/review-guard-unify.js';
import { codigoComoEnSap } from './pure/sap-item-code.js';
import { matchesAllTokens } from './pure/search.js';
import {
  buildAgregadosDeps,
  isVistaParcial,
  reservasDesactualizadas,
} from './pure/stock-agregados-deps.js';
import {
  getStockBreakdown,
  invalidateStockBreakdownCache,
  STOCK_LABELS,
} from './pure/stock-breakdown.js';
// R8 §3 (2026-11-30): freshness de STOCK_MAP + anti-regresión.
// Expuesto a index.html para loadStockSnapshot, _applyStockSnapshotDoc,
// syncSapStock y el badge del header (_updateSapHealthBadge).
import {
  buildFreshness as buildStockFreshness,
  classifyFreshness as classifyStockFreshness,
  describeFreshness as describeStockFreshness,
  humanizeAge as humanizeStockAge,
  FRESHNESS_THRESHOLDS as STOCK_FRESHNESS_THRESHOLDS,
  SOURCE_PRIORITY as STOCK_SOURCE_PRIORITY,
  shouldApplyStockUpdate,
  toMsEpoch as toMsEpochStock,
} from './pure/stock-freshness.js';
import {
  getStockDesglose,
  getStockPorCliente,
  getStockPorClienteMemo,
  getStockRealmenteDisponible,
  getStockUtilizableParaClienteExAsig,
  lineReservesStock,
} from './pure/stock-realmente-disponible.js';
// v1435 §58 (2026-10-23): textos autoexplicativos para el modal Sugerencias.
import {
  LEYENDA as SUG_LEYENDA,
  TOOLTIP_ALTERNATIVAS as SUG_TOOLTIP_ALTERNATIVAS,
  TOOLTIP_FALTAN as SUG_TOOLTIP_FALTAN,
  explicarMatch as sugExplicarMatch,
} from './pure/sugerencias-explain.js';
// resumirSincronizaciones lo importa directo el chunk del Panel de Control
// (2026-12-22): así la lista de controles no ocupa lugar en el paquete principal.
import { textoActualizado } from './pure/sync-status.js';
import {
  buildAsigRefsForLine,
  buildUnifiedFromAudit,
  dedupeLinesByCode,
  getRowColorClass,
  mergeLinesFromOrders,
} from './pure/unificar-ordenes.js';
import { computeVirtualAsigFifo } from './pure/virtual-asig-fifo.js';
import * as visitasRapidas from './pure/visitas-rapidas.js';
// v1466 (2026-10-26): hotfix STOCK_CHANGED loop reportado por Santi ~16:46 ART.
// Waitlists CPST con pedidosOrigenes[] en doc pero items[].origen vacío → el
// payload CF llegaba sin origen → fórmula global → qtyBO>0 → STOCK_CHANGED.
// Deriva origen+asigRefs por SKU desde pedidosOrigenes del documento como
// fallback cuando items no los tienen.
import {
  buildOrigenesBySkuFromWaitlist,
  enrichItemWithCpstOrigen,
} from './pure/waitlist-cpst-origen.js';
// v1526: filas del Excel "Exportar pedido" (Stock Asignado / Original / Completo).
import { buildWaitlistExportRows, isStockAsignadoItem } from './pure/waitlist-export-rows.js';
import { shouldIncludeWaitlistDoc } from './pure/waitlist-filter.js';
import { computeHasExceed } from './pure/waitlist-has-exceed.js';
import {
  isWaitlistQtyMinusDisabled,
  nextWaitlistQty,
  parseWaitlistQtyInput,
} from './pure/waitlist-qty-stepper.js';
// R10 §11 Opt 8 (2026-11-30): query builder para filtrar closedAt==null server-side.
// Feature flag OFF por default — prototipo aislado. Ver pure/waitlist-query-builder.js.
import {
  applyClientFilter as applyWaitlistClientFilter,
  buildWaitlistQuery,
  isWaitlistClosedFilterEnabled,
  WAITLIST_CLOSED_FILTER_FLAG,
} from './pure/waitlist-query-builder.js';
import {
  buildExcludedPedidoIdsForRepetido,
  filterYaEnOtroPedidoForLine,
  lineCountsAsPedidoAnterior,
} from './pure/waitlist-repetido-filter.js';
// Filtro de vendedor + card "Disponible (Con Stock)" del panel Pedidos en espera.
import {
  buildFirmesPropiasIndex,
  buildVendorFilterOptions,
  computeDisponibleConStockTotal,
  filterWaitlistsByVendor,
  VENDOR_FILTER_ALL,
  VENDOR_FILTER_NONE,
  waitlistVendorKey,
} from './pure/waitlist-sidebar-summary.js';
import {
  findOpenWaitlistsForClient,
  formatWaitlistForConfirm,
} from './pure/waitlist-unique-per-client.js';
// §59 (2026-10-23) — visibilidad VDE: filtro de revision_waitlist por
// `assignedVendorUid` (del cliente master) en vez de `ownerUid` (quién cargó).
// Reemplaza el filtro inline buggy del sidebar que ocultaba órdenes cargadas
// por otros users para clientes del VDE.
import {
  filterWaitlistsForVendor,
  isWaitlistVisibleForVendor,
} from './pure/waitlist-visibility.js';
import { normalizeWarehouseBreakdown } from './pure/warehouse-breakdown-normalize.js';
import { computeWaitlistCardClasses, isWaitlistCpst } from './pure/wl-sidebar-classes.js';
import { createSapClient } from './sap-client.js';
import { applySentryUserContext } from './sentry.js';
import { instalarTotp } from './totp-firebase.js';
// Dominios que quedan en el shell (side-effect imports, cada uno registra window.foo).
// Estos DEBEN estar en el shell porque el inline los llama al login vía
// attachFirebaseListeners() o durante init.
import './domains/planner/grupos.js';
import './domains/planner/revision.js';
import './domains/targets.js'; // ensureTargetsListener al login
import './domains/campanias.js'; // isCampaignApplicableToVendor + describeCampaignScope
import './domains/dashboard.js'; // listenCampaigns al login + getVendorForKey + renderDashboard
// v811 (Loop iter 8): seguimiento extraido a chunk lazy. Los listeners
// attachSegNotes/StatusListener corren dentro de openSeguimientoModal,
// no al login → seguro lazy. Stubs abajo.
import './domains/rutas.js'; // ensureVisitsListener + ensureCustomRoutesListener al login
import './domains/rendiciones.js'; // ensureRendicionesListener al login
// v1178 (2026-10-07) Perf C1: notificaciones extraido a chunk lazy. 73 KB raw.
// Stubs registrados abajo. El listener Firestore (myNotifications + unsubMyNotifs
// + ensureNotifsListener + updateNotifsBadge) sigue en inline index.html, asi que
// las notifs llegan y actualizan el badge al login. La UI renderea cuando el user
// abre el tab (stub dispara chunk load ~200ms, dedup via loader).
import './domains/product-picker.js'; // getSkuIndex/Tokens usados por matchSkuFromTitle wrapper (inline L3408)
import './domains/exports-sap.js'; // renderSapClientes/Productos usados por sap-admin-panel switchSapTab
import './domains/visitas.js'; // compressImage usado por notificaciones + rendiciones + ensureClientLocsListener
import './domains/pedidos-modal.js'; // openPedidoModal + doConfirmPedido override pattern (fragmento C del inline)
import './domains/master-clientes.js'; // ensureClientMasterListener al login + clientMasterCache (15+ callers)
import './domains/sap-integration-modal.js'; // ensureSapVendorsListener al login
import './domains/sap-service-layer.js'; // sapSL objeto usado por sap-auto-send
import './domains/sap-auto-send-listener.js'; // ensureSapAutoSendListener reactivo
import './domains/sap-admin-panel.js'; // listenSapMaps + ensureSapConfigListener al login
// Stack S-2 T4 (fire-and-forget, 20% sampling, no behavior change).
import './domains/recomendados-boton.js'; // botón de Pedidos recomendados según permiso
import './domains/mobile-shell.js'; // Inicio + barra inferior del celular (v1660)
import './domains/instrumentation.js'; // initInstrumentation (Web Vitals + cache + timing)

// v810 (Loop iter 7): panel-control extraido a chunk lazy (Mariano-only, on-demand).
// Stubs registrados abajo. NO importar aca — el chunk se carga cuando Mariano
// clickea "Panel de Control" en el header.

// === Chunks lazy (E3): stubs proxy que hacen loadChunk + re-invoke ===
// Cada entrada { chunkName: [exportNames] } genera stubs window.foo que al primer
// llamado inyectan <script src="./chunks/<name>.js"> y luego invocan la función real.
// La lista debe MATCHEAR la de build.js LAZY_CHUNKS (fuente de verdad).
installChunkStubs('exports-core', [
  'closeExportAnalisis',
  'closeExportDialog',
  'closeMonthPicker',
  'confirmMonthPicker',
  'exportMasterClientes',
  'exportPreciosStock',
  'exportTargetsZonas',
  'exportToExcel',
  'openExportAnalisis',
  'showMonthPicker',
]);
installChunkStubs('exports-advanced', [
  'exportAuditExcel',
  'exportExecutive',
  'exportML',
  'exportPhotosZip',
  'exportPowerBI',
  'exportVisitsExcel',
  'exportVisitsWithEmbeddedPhotos',
  // v371+: export dataset ZIP para pipelines ML (admin/gerente only)
  'openExportFormatModal',
  'closeExportFormatModal',
  'exportDatasetZip',
  // v1413 §51 (2026-10-22): Mariano-only, Reportes Excel > Infracciones MELI.
  'exportInfraccionesMeli',
]);
// v1505 (2026-10-28): Reparto export + import Excel. Chunk disparado por
// botones del modal Reparto ("Excel editable" + "Importar Excel").
installChunkStubs('exports-reparto', [
  'exportRepartoManualExcel',
  'openRepartoImportDialog',
  'closeRepartoImportDialog',
  'handleRepartoImportFileChange',
  'confirmRepartoImportApply',
]);
// Doble verificación de los administradores: el pedido de código va en el
// arranque (se usa al iniciar sesión); la pantalla para activarla, aparte.
instalarTotp();
installChunkStubs('doble-verificacion', ['abrirDobleVerificacion', 'avisarDobleVerificacion']);
installChunkStubs('admin-users', [
  'addAllowedEmail',
  'bulkAssignApprover',
  'changeUserPassword',
  'closeAdminPanel',
  'closeTotpSetupModal',
  'confirmTotpSetup',
  'deleteGeminiApiKey',
  'deleteGmapsApiKey',
  'deleteUserRole',
  'disableTotp',
  'generateNewTotp',
  'openAdminPanel',
  'openTotpSetup',
  'removeAllowedEmail',
  'saveGeminiApiKey',
  'saveGmapsApiKey',
  'saveUserRole',
]);
installChunkStubs('forecast', [
  'openForecastModal',
  'closeForecastModal',
  'switchForecastTab',
  'onSalesPlanFileForFamilia',
  'openForecastStatDetail',
  'onRecoSearchChange',
  'onRecoFamiliaChange',
  'onRecoFilterMinChange',
  'exportRecoExcel',
  'discontinueSku',
  'reactivateSku',
  'onRecoTarjeta',
]);
installChunkStubs('panel-control', ['openPanelControl', 'closePanelControl', 'renderPanelControl']);
// v1529 (2026-10-29): Dashboard de Ventas (chunk lazy, misma lista que build.js).
installChunkStubs('dashboard-ventas', ['openDashboardVentas', 'closeDashboardVentas']);
// v1540 APP-06: Pedidos del mes (facturación por cliente/SKU).
installChunkStubs('pedidos-del-mes', ['openPedidosDelMes', 'closePedidosDelMes']);
installChunkStubs('pedidos-recomendados', ['openPedidosRecomendados', 'closePedidosRecomendados']);
installChunkStubs('plan-demanda', ['openPlanDemanda', 'closePlanDemanda']);
installChunkStubs('plan-demanda-boton', ['mostrarBotonPlanDemanda']);
// v1283 (2026-10-20): reemplazo de 'seguimiento' chunk por 'cartera-vendor'.
// El modal viejo (6 tabs) fue tirado; el nuevo es dashboard de analisis de
// cartera por vendedor. Ver docs/superpowers/specs/2026-10-20-cartera-vendor-analisis-design.md
installChunkStubs('cartera-vendor', [
  'openCarteraModal',
  'closeCarteraModal',
  'onCarteraVendorChange',
  'onCarteraChipClick',
  'onCarteraSearchChange',
  'onCarteraSortClick',
  'exportCarteraToExcel',
]);
installChunkStubs('meli', ['openMeliModal', 'closeMeliModal', 'setMeliSubtab']);
// v1178 (2026-10-07) Perf C1: notificaciones chunk. KNOWN BUG preservado del
// legacy: window.markAllNotifsRead esta declarada 2 veces en el chunk; la 2da
// pisa a la 1ra en runtime. TODO code review consolidar.
installChunkStubs('notificaciones', [
  'openNotifsPanel',
  'closeNotifsPanel',
  'populateTaskTargets',
  'copyAltaCliShareLink',
  'shareAltaCliViaWhatsapp',
  'setAltaCliSubtab',
  'submitAltaRapida',
  'onAltaCliFile',
  'removeAltaCliFile',
  'submitClientApplication',
  'deleteMyAltaCli',
  'openClientApplicationDetail',
  'closeClientApplicationDetail',
  'approveClientApplication',
  'rejectClientApplication',
  'setNotifsTab',
  'deleteNotif',
  'markAllNotifsRead',
  'openImgViewer',
  'closeImgViewer',
  'syncUsersDirectory',
  'onTaskImageInput',
  'removeTaskFormImage',
  'sendTaskNotification',
  'completarTask',
  'markNotifRead',
  'contactarDesdeNotif',
  'renderNotifsList',
  'ensureAltaCliListener',
  'updateNotifsTabCounts',
  'populateAltaCliProvincias',
  'notifItemHtml',
]);

const phase0 = {
  version: 'v333',
  pure: {
    normClientName,
    titleCase,
    displayVendorName,
    escapeHtml,
    normTitle,
    normalizeSearch,
    calcClientDiscount,
    matchesAllTokens,
    findSapDuplicateForProvisorio,
    matchSkuFromTitle,
    suggestForSku,
    passesTypeFilter,
    shouldIncludeWaitlistDoc,
    // R10 §11 Opt 8 (2026-11-30): expose query builder + flag reader.
    waitlistQueryBuilder: {
      buildWaitlistQuery,
      isWaitlistClosedFilterEnabled,
      applyClientFilter: applyWaitlistClientFilter,
      WAITLIST_CLOSED_FILTER_FLAG,
    },
    computeHasExceed,
    // v1538 APP-03: control [−][n][+] de Pedido original (modal Pedido en espera).
    waitlistQtyStepper: { nextWaitlistQty, parseWaitlistQtyInput, isWaitlistQtyMinusDisabled },
    computeWaitlistCardClasses,
    isWaitlistCpst,
    findOpenWaitlistsForClient,
    formatWaitlistForConfirm,
    // v1421 §55: filtro aviso "pedido anterior" del modal Pedido en Espera.
    buildExcludedPedidoIdsForRepetido,
    filterYaEnOtroPedidoForLine,
    lineCountsAsPedidoAnterior,
    // v1416 §42.2 — expuestos como `reviewGuardUnify.*` para claridad semántica
    // y por si el inline necesita invocarlos directamente (fallback inline usa
    // la copia dentro del guard; expose aquí es para tests + consumidores
    // futuros).
    reviewGuardUnify: {
      mergeWaitlistIntoOrderLines,
      buildUnifiedAtReviewUpdate,
      formatUnifyConfirmMessage,
    },
    // §57 (2026-10-23) — fuente única del chequeo "waitlists abiertas de un
    // cliente" con exclude de la propia waitlist origen. Usado por el guard
    // informativo del cliente (src/domains/pedidos-modal.js). El servidor usa
    // el espejo (functions/core/open-waitlists.js).
    openWaitlists: {
      findOpenWaitlistsForClient: findOpenWaitlistsForClientExcludingSelf,
      formatWaitlistForMessage,
    },
    // §59 (2026-10-23) — visibilidad VDE por `assignedVendorUid`.
    waitlistVisibility: {
      isWaitlistVisibleForVendor,
      filterWaitlistsForVendor,
    },
    // Panel Pedidos en espera: filtro de vendedor + card Disponible (Con Stock).
    waitlistSidebarSummary: {
      buildFirmesPropiasIndex,
      buildVendorFilterOptions,
      computeDisponibleConStockTotal,
      filterWaitlistsByVendor,
      VENDOR_FILTER_ALL,
      VENDOR_FILTER_NONE,
      waitlistVendorKey,
    },
    // v1534 (2026-11-02): alcance por rol de las exportaciones (lo usa
    // chunks/exports-core.js; expuesto para pruebas desde la consola).
    exportScope: {
      buildExportScope,
      normVendorKey: normExportVendorKey,
      resolvePedidoVendorKey,
      vendorColumnForPedido,
    },
    masterRowVendor,
    resolveClientVendorFromMaster,
    enrichPayloadWithClientVendor,
    formatAssignedVendorReason,
    computeCpstRevertPlan,
    sumRevertUnits,
    // v1521 (2026-10-29): pre-flight CPST tolerante a ASIG huérfanas.
    cpstOrigenesPlan: {
      planCpstOrigenes,
      formatAsigHuerfanaAviso,
    },
    collectAsigRefsForCancel,
    sumUnitsToFreeOnCancel,
    collectAsigRefsForItemCancel,
    computeRecorteVendedorPlan,
    sumQtyBySku,
    mergeLinesFromOrders,
    dedupeLinesByCode,
    getRowColorClass,
    buildUnifiedFromAudit,
    buildAsigRefsForLine,
    splitPedidoLine,
    reenrichPedidoLine,
    // v1466 §64 (2026-10-26): fallback origen+asigRefs desde pedidosOrigenes.
    waitlistCpstOrigen: {
      buildOrigenesBySkuFromWaitlist,
      enrichItemWithCpstOrigen,
    },
    // v1470 (2026-10-26) §64 — sanitizador undefined para writes Firestore.
    firestoreSanitize: {
      stripUndefined,
      isSanitizedPath,
    },
    // v1471 §68 (2026-10-26) — mensajes humanos para vendedores.
    mensajesVendedor: {
      MENSAJES_VENDEDOR,
      PALABRAS_PROHIBIDAS,
      getMensajeParaErrorCode,
      SERVER_ERROR_CODES_MAPEADOS,
      getServerErrorCode,
      formatServerErrorAlert,
      formatMensajeConCodigo,
      isRoleRequiredError,
    },
    // PR1 (v1474 2026-10-26 §71) — parse fecha tolerante a múltiples formatos.
    // v1479 (2026-10-27 §76): pedidoDateForPlanner + plannerCutoffIsoForQuery
    // unifican los 3 call-sites del Planner que leen fecha de /pedidos.
    parseDateFlexible: {
      parseFirestoreDate,
      toIsoStringFlexible,
      formatFirestoreDate,
      isFirestoreTimestamp,
      pedidoDateForPlanner,
      plannerCutoffIsoForQuery,
    },
    // Stack S-7 P1-C (v1588 2026-11-25) — enforcement pre-confirm de versión
    // mínima. `shouldForceReload` decide; el hook del navegador (en
    // index.html) consume el resultado y muestra modal + reload preservando
    // borrador en localStorage['shimano_zonas_pending_v1'] (CLAUDE.md §101).
    minVersionCheck: {
      parseAppVersion,
      shouldForceReload,
      compareAppVersion,
    },
    // v1484 §83 (2026-10-27) — resolve prov/loc huérfano via client_master.
    // v1488 §86 (2026-10-27) — fuente única para los 2 exports de backorder
    // (panel + modal). Consolidación §56 + default includeExpired=true §40.1.
    backorderExport: {
      computeBackorderExportRows,
      formatBackorderFiltrosHeader,
    },
    resolveOrphanPedidoLocation: {
      resolveOrphanPedidoLocation,
    },
    // v1482 §82 (2026-10-27) — Ficha Cliente labels fuente única. Reusado por
    // exportMasterClientes + cartera-vendor columna TIPO + tests.
    // v1539 APP-04: ficha desplegable del Master de Clientes.
    fichaClienteMaster: { buildFichaClienteMaster },
    fichaClienteLabels: {
      FICHA_CLASIF_LABELS,
      labelForFichaField,
      fichaClienteClasifRow,
      fichaClienteBuyerRow,
      fillDashInEmpty,
      // v1485 §84 (2026-10-27 bug fix): búsqueda del doc client_master por
      // cardCode. Fix para MAXERA donde el slug `clientLocId(prov, loc, name)`
      // no matcheaba el doc real con los campos Ficha.
      findCmDataByCardCode,
    },
    fichaSegmentacion: {
      SEGMENTACION_FIELDS,
      SEGMENTACION_FIELD_KEYS,
      isValidSegmentacionValue,
      normalizeSegmentacion,
      segmentacionLabel,
    },
    // PR4 (v1477 2026-10-26 §75) — resolve-line-desc.
    // PR2 (v1504 2026-10-28) — + resolveLineDescLive (catalog gana) + builder.
    resolveLineDesc: {
      resolveLineDesc,
      resolveLineDescLive,
      buildCatalogDescMapFromProducts,
      hasDesc,
    },
    // Validar backorder al cargar. Pure + espejo.
    backorderCarga,
    // §J (v1455 2026-10-25) — BO absorb al confirmar. Pure + espejo.
    absorbBoOnConfirm: {
      computeBoAbsorption,
      applyAbsorptionsToLines,
      buildBackfillUpdate,
    },
    // Perfil operativo PACHI (2026-10-26) — ÚNICA fuente de verdad del UID
    // + guards centralizados. Documentado en INFORME_CAMBIOS_PACHI.md.
    pachiRestrictions: {
      PACHI_UID,
      PACHI_UIDS,
      PACHI_EMAIL,
      PACHI_VENDOR_KEY,
      isPachiRestricted,
      isPachiBodyFlagActive,
      pachiGuard,
      // v1481 §81 (2026-10-27): lista única de botones del sidebar-left ocultos
      // + wrappers de open*Modal() bloqueados por otro camino.
      PACHI_HIDDEN_SIDEBAR_LEFT_BTN_IDS,
      PACHI_BLOCKED_OPEN_FNS,
      isSidebarLeftBtnHiddenForPachi,
      // v1507 iter 8 (2026-10-28): botones del header-top ocultos para PACHI.
      // Fuente única paralela a PACHI_HIDDEN_SIDEBAR_LEFT_BTN_IDS.
      PACHI_HIDDEN_HEADER_BTN_IDS,
      isHeaderBtnHiddenForPachi,
      // v1493 §92 (2026-10-27) iter 4: fuente única del gate `can-revision`.
      canRevisionEmailOrUid,
      // v1496 §95 (2026-10-27) iter 6: ¿puede borrar waitlist card? PACHI
      // solo propios; VDE regular + admin cualquiera.
      canDeleteOwnWaitlist,
    },
    // v1495 §94 (2026-10-27): fuente única labels producto (desc/cat/fam/sub)
    // para el picker + audits. Evita "UNDEFINED UNDEFINED UNDEFINED" literal.
    productLabels: {
      formatProductCatLineParts,
      formatProductDesc,
      hasFullClassification,
    },
    // v1497 §96 (2026-10-27): pure fn export Reparto robusta a campos faltantes.
    repartoExport: {
      computeRepartoExportRows,
      filterIngresosForExport,
      formatRepartoFiltrosHeader,
      safeStr,
      safeNum,
      safeTs,
    },
    // v1498 §97 (2026-10-27): consolidar clientesBO por cliente+SKU en
    // Reparto. Fuente única (fix bug URQUIOLA + CUDC201XG 2 filas → 1 fila 17 un).
    filtroClientesReparto,
    repartoConsolidate: {
      consolidateClientesBO,
      distributeQtyFifo,
      distributeRepartoCliente,
      groupKeyForClienteBO,
    },
    // v1649 (2026-12-13): cards virtuales del modal Reparto para SKUs con BO
    // vigente sin ingreso físico. Permite reparto manual pre-ingreso.
    repartoVirtual: {
      buildVirtualRepartoCards,
      isVirtualIngreso,
      separarIngresosVigentes,
      VIRTUAL_INGRESO_ID_PREFIX,
      VIRTUAL_INGRESO_SOURCE,
    },
    // v1505 (2026-10-28): template editable Reparto + import validator.
    // 9 columnas (7 editables + 2 técnicas grises) + fórmula Excel.
    // Validación re-usa el shape de clientesBO y chequea 6 casos de error.
    repartoExcelExport: {
      computeRepartoExcelExportRows,
      filterIngresosForExcelExport,
      buildRepartoExcelFileName,
      safeNumExcel,
      safeStrExcel,
    },
    repartoExcelImport: {
      validateRepartoExcelImport,
      groupImportMatchesByReparto,
    },
    // v1499 §98 (2026-10-27): política lectura Firestore server vs cache.
    // Fuente única: lista colecciones críticas (stock_snapshot, pedidos,
    // revision_waitlist, ingresos_reparto) que SIEMPRE van a server.
    firestoreReadPolicy: {
      ALWAYS_SERVER_PATHS,
      shouldReadFromServer,
      getReadOptionsForPath,
      shouldIgnoreCachedSnapshot,
      shouldAcceptSnapshot,
    },
    // R8 §3 (2026-11-30): estado de frescura de STOCK_MAP + anti-regresión.
    // Usado por index.html para:
    //  - loadStockSnapshot (fetch stock.json): no sobrescribe fuente más nueva.
    //  - _applyStockSnapshotDoc (listener Firestore): fuente primaria.
    //  - syncSapStock (admin SL manual): fuente intermedia.
    //  - _updateSapHealthBadge (header): texto + color según status.
    stockFreshness: {
      buildFreshness: buildStockFreshness,
      classifyFreshness: classifyStockFreshness,
      describeFreshness: describeStockFreshness,
      humanizeAge: humanizeStockAge,
      shouldApplyStockUpdate,
      toMsEpoch: toMsEpochStock,
      FRESHNESS_THRESHOLDS: STOCK_FRESHNESS_THRESHOLDS,
      SOURCE_PRIORITY: STOCK_SOURCE_PRIORITY,
    },
    // Tarea L (v1457 2026-10-25) — "entrada del backorder" (filas rojas) +
    // Excel idéntico. Pure + espejo. Textos UI aparte en L_BO_ENTRY_TEXTS.
    boEntry: {
      computeBoEntryRows,
      setBoEntryRowResolution,
      unresolvedBoEntryRows,
      isExcelIdenticalToOpenOrder,
      findIdenticalOpenOrder,
      texts: L_BO_ENTRY_TEXTS,
    },
    // v1418 §53 (2026-10-22): "va a SAP" neto unificado.
    computeVaASap,
    readDiscountPct,
    sumConfirmedBruto,
    redistributeAsigLine,
    columnEnteredAt,
    columnBreakdown,
    columnStats,
    formatAge,
    renderSkeletonRowsPure,
    reportCriticalErrorPure,
    stockAgregados: { buildAgregadosDeps, isVistaParcial, reservasDesactualizadas },
    getStockRealmenteDisponible,
    getStockDesglose,
    getStockPorCliente,
    getStockPorClienteMemo,
    getStockUtilizableParaClienteExAsig,
    getStockBreakdown,
    invalidateStockBreakdownCache,
    STOCK_LABELS,
    normalizeWarehouseBreakdown,
    // Stack S-6 T2 (2026-11-25) — cache + prewarm wrappers del breakdown.
    // Grupo `stockCache` (PR #1441): getStockBreakdownCached envuelve
    // getStockBreakdown con cache por contenido (clave = SKU + estado
    // observable) y TTL 30s. Drop-in: devuelve el MISMO shape que el pure
    // en cold miss y la misma ref en hit.
    stockCache: {
      getStockBreakdownCached,
      buildStockCacheKey,
      clearStockCache,
      getStockCacheStats,
      STOCK_CACHE_TTL_MS,
    },
    // Grupo `prewarmStock` (PR #1440): schedulePrewarm pre-carga breakdown
    // de un lote de SKUs en background (via requestAnimationFrame o similar
    // en el caller). buildDepsHash arma la clave para identificar el estado
    // actual de pedidos+snapshot. clearPrewarmCache se llama en logout.
    prewarmStock: {
      schedulePrewarm,
      getPrewarmedBreakdown,
      buildDepsHash,
      cacheKeyFor: prewarmCacheKeyFor,
      clearPrewarmCache,
      getPrewarmStats,
    },
    buildPopupStockSkuLineas,
    renderPopupStockSkuPlainText,
    renderPopupStockSkuPlainTextMultiBlock,
    buildWaitlistExportRows,
    isStockAsignadoItem,
    dispParaLineaReview,
    lineReservesStock,
    computeVirtualAsigFifo,
    computeBackorderSkuMap,
    computeBackorderRawLines,
    canViewPanel,
    computeHealthStatus,
    computeAgeMinutes,
    formatAgeLabel,
    computePedidosBreakdown,
    computeBackorderTotals,
    computeStrictOverlap,
    filterOpsLogRecent,
    summarizeGhActionsStatus,
    summarizeSentryStatus,
    summarizeSapSlHealth,
    computeSentryRateSpike,
    summarizeFirestoreQuota,
    summarizeCollectionsGrowth,
    findStuckPendingPedidos,
    findDeadProvisorios,
    summarizeStorageUsage,
    textoActualizado,
    summarizeCfHealth,
  },
  sentry: { applySentryUserContext },
  sap: { createSapClient },
  // R12 §3 (2026-11-30): guard de ambiente Firebase. index.html lo usa post-boot
  // (si cargó a tiempo) para loguear estructurado + hard-fail en el caso
  // hostname staging + projectId prod. El bundle también incluye el guard
  // inline en index.html como safety net si el import tardío no estuvo listo.
  firebaseEnvGuard: {
    classifyHostname,
    evaluateFirebaseEnvGuard,
    enforceFirebaseEnvGuard,
    PROD_PROJECT_ID,
    STAGING_PROJECT_ID,
    PROD_HOSTNAMES: FBG_PROD_HOSTNAMES,
    STAGING_HOSTNAMES: FBG_STAGING_HOSTNAMES,
    DEV_HOSTNAMES: FBG_DEV_HOSTNAMES,
  },
};

if (typeof window !== 'undefined') {
  // @ts-expect-error — window augmentation runtime-only
  window.__phase0 = phase0;
  // Código del producto como está escrito en SAP (lo usa todo envío a SAP).
  // @ts-expect-error — augmentation runtime-only
  window.sapGetProductCode = (c) => codigoComoEnSap(c, window._sapStockCodes);
  // v426 (2026-08-07): displayVendorName expuesto globalmente porque el
  // inline de index.html tambien lo necesita (varios lugares que muestran
  // titleCase(vendor) al user y ahora deben usar el helper con override).
  // @ts-expect-error — augmentation runtime-only
  window.displayVendorName = displayVendorName;
  // v1210 (2026-10-08): redistributeAsigLine expuesta globalmente porque el
  // handler inline del modal "Reparto" (_repExecute) la invoca con pedido+sku+newQty.
  // @ts-expect-error — augmentation runtime-only
  window.redistributeAsigLine = redistributeAsigLine;
  // v1346: motor sugerencias expuesto al inline (modal Sugerencias).
  // @ts-expect-error — augmentation runtime-only
  window.suggestForSku = suggestForSku;
  // Pantalla "validar backorder al cargar": la abren las cargas del inline.
  // @ts-expect-error — augmentation runtime-only
  window.abrirValidarBackorder = abrirValidarBackorder;
  // Visita / Contacto rápido en lista para tildar: helpers para el modal inline.
  // @ts-expect-error — augmentation runtime-only
  window.visitasRapidas = visitasRapidas;
  // Guardar en lista de espera. `firebase` y las funciones del inline se
  // resuelven al usarlas: todavía no existen cuando carga el bundle.
  const w = /** @type {any} */ (window);
  const ordenEnEspera = (/** @type {string} */ id) =>
    w.firebase.firestore().collection('revision_waitlist').doc(id);
  const cargaEspera = crearCargaEspera({
    leerModo: async () => {
      const snap = await w.firebase
        .firestore()
        .collection('app_config')
        .doc('backorder_carga')
        .get();
      return snap.exists ? snap.data().modo : null;
    },
    actual: (payload, sourceLabel, opts) =>
      w._createOrUnifyWaitlistPayload(payload, sourceLabel, opts),
    llamar: async (envio) => {
      const fns = w.firebase.app().functions('southamerica-east1');
      return (await fns.httpsCallable('guardarCargaEsperaCF')(envio)).data;
    },
    abrirPantalla: (data, previas) => abrirValidarBackorder(data, { previas }),
    enriquecer: (payload) => w._enrichPayloadWithClientVendor(payload),
    leerOrden: async (id) => (await ordenEnEspera(id).get()).data(),
    preguntaUnificar: (orden, otras) => w._textoUnificarEspera(orden, otras),
    confirmar: (texto) => window.confirm(texto),
    avisar: (texto, ms) => w.showSyncTag(texto, ms),
    mostrarError: (texto) => window.alert(texto),
    registrarFallo: (e, sourceLabel) =>
      w._logClientWriteFailed('revision_waitlist', e, {
        handler: 'guardarCargaEspera',
        op: sourceLabel,
      }),
    refDe: ordenEnEspera,
    ahora: () => Date.now(),
    nuevoId: () => w.firebase.firestore().collection('revision_waitlist').doc().id,
  });
  // Confirmar pedidos y Generar Backorder: mismo interruptor.
  const confirmacion = crearConfirmacion({
    activa: cargaEspera.activa,
    enviar: (docData) => w._tryCommitPedidoCF(docData),
    abrirPantalla: abrirValidarBackorder,
    esperar: (texto) => {
      if (texto) w.showSyncTag(texto, 90000);
      else document.getElementById('sync-tag')?.classList.remove('show');
    },
    avisar: (texto, ms) => w.showSyncTag(texto, ms),
    mostrarError: (texto) => window.alert(texto),
    confirmar: (texto) => window.confirm(texto),
    recargar: () => window.location.reload(),
    registrarFallo: (e) =>
      w._logClientWriteFailed('pedidos', e, { handler: 'confirmarPedido', op: 'confirmar' }),
    nuevoId: () => w.firebase.firestore().collection('pedidos').doc().id,
  });
  w._confirmacionBackorder = confirmacion;
  w._iniciarCargaEspera = (/** @type {boolean} */ hayUsuario) => {
    confirmacion.olvidar();
    return cargaEspera.iniciarSesion(hayUsuario);
  };
  w._cargaEsperaActiva = cargaEspera.activa;
  w._guardarCargaEspera = cargaEspera.guardar;
  // v1435 §58: textos autoexplicativos (leyenda, tooltips, etiqueta por fila)
  // expuestos a los handlers inline del modal Sugerencias.
  // @ts-expect-error — augmentation runtime-only
  window.__sugExplain = {
    LEYENDA: SUG_LEYENDA,
    TOOLTIP_FALTAN: SUG_TOOLTIP_FALTAN,
    TOOLTIP_ALTERNATIVAS: SUG_TOOLTIP_ALTERNATIVAS,
    explicarMatch: sugExplicarMatch,
  };
}

export default phase0;
