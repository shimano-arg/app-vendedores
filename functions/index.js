// @ts-check
/**
 * Cloud Functions entry point para app-vendedores-shimano.
 *
 * Fase 0:
 *   - E5: sapProxy — callable HTTPS que enruta llamadas SL server-side
 *     con creds del Secret Manager. Reemplaza el fetch directo desde el
 *     browser (que hoy lee creds de app_config/sap_integration).
 *   - E6: dailyFirestoreBackup — scheduled function que exporta Firestore
 *     a gs://<project>-backups/firestore/{YYYY-MM-DD}/ (implementado en E6).
 *
 * Region: southamerica-east1 (mismo que Firestore + Storage del proyecto).
 */

import {
  scrypt as _scryptCb,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { defineSecret } from 'firebase-functions/params';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import nodemailer from 'nodemailer';
import { adjustBackorderCore } from './core/adjust-backorder-core.js';
import { updateAsigLineState } from './core/asig-recycle-core.js';
// v750 (2026-08-31): tracking de transiciones ASIG para analytics mes-a-mes.
import { detectAsigTransitions, writeTransitionsBatch } from './core/asig-transitions-core.js';
import { expireAsigLinesTTL } from './core/asig-ttl-core.js';
import {
  authorizeSecretOp,
  base32Decode,
  checkRecentGoogleReauth,
  disableTotpCore,
  getTotpStatusCore,
  setPasswordCore,
  setTotpCore,
  TransientAuthError,
  verifyPasswordCore,
  verifyTotpCore,
} from './core/auth-secrets-core.js';
// B2-A (2026-11-26): login + TOTP verificados server-side. S-8 B1.
// passwordHash/passwordSalt/totpSecret nunca llegan al browser.
import { verifyLoginCore } from './core/auth-verify-login-core.js';
// v818 (2026-09-07): auto-envio pedidos confirmed a SAP via CF trigger. Elimina
// dependencia del auto-send client-side (que solo corria en sesion admin/gerente
// con SL activo). Fix bug reportado por Mariano: pedidos VDE confirmed quedaban
// invisibles a SAP hasta que admin abria la app.
// v921 (2026-09-14): auto-confirm pedidos estancados en pending > 10 min.
// Idea Mariano: VDEs olvidan clickear "CONFIRMAR DEFINITIVO", los pedidos
// quedan sin llegar a SAP. Este core scanea + promueve stage='confirmed';
// el trigger onPedidoConfirmedSendToSap ya hace el envio SAP real.
import { autoConfirmPendingPedidos } from './core/auto-confirm-pending-core.js';
import { AUTO_SEND_RESULT, handleAutoSendSap } from './core/auto-send-sap-core.js';
import { runDailyBackup } from './core/backup-core.js';
// Cache en memoria acotada (Dashboard de Ventas, v1529).
import { createBoundedCache } from './core/bounded-cache.js';
// SEC F1A (2026-11-24): gate por rol aprobado (H1, H7, H9).
import { authorizeCaller, PACHI_UIDS } from './core/caller-role-gate.js';
import { handleSyncCarteraVendor } from './core/cartera-vendor-core.js';
// E2 §stock-servidor-atomico (2026-10-23)
import { commitPedidoCore } from './core/commit-pedido-core.js';
import { dashboardVentasCore } from './core/dashboard-ventas-core.js';
// v1056 (2026-09-24): denormaliza attrs comerciales de la última visita al doc
// del cliente en client_master. Última visita gana (LWW por fecha).
import { denormVisitToClientMaster } from './core/denorm-visit-to-client-master-core.js';
import { leerPlanilla } from './core/deposito-nur-sheets-client.js';
import { sincronizarDeposito } from './core/deposito-nur-sync-core.js';
import { CONFIG as DEPOSITO_NUR_CONFIG, vigilarDeposito } from './core/deposito-nur-vigia-core.js';
// S-7 P0-A Fase 2 (2026-11-25): directory de users sin secretos. Cierra S04
// para pantallas afectadas por #1445 (Planner + Master Clientes).
import { getUsersDirectoryCore } from './core/directory-core.js';
import { isDep12RepartoEnabled } from './core/feature-flags.js';
// §63 Fase 3 Capa 2 (2026-10-23 v1445): fetchStockLiveCF — live query SL
// gated por flag app_config/live_sl.enabled (default false).
import { fetchStockLiveCore } from './core/fetch-stock-live-core.js';
// v1279 (2026-10-14): FIFO automatico eliminado — reemplazado por reparto
// manual (reparto-core.js + reparto-migration-core.js). Historia:
// v1277 dual mode → v1278 FIFO disabled → v1279 FIFO deleted.
import { runGeminiOcr, toClientOcrError } from './core/gemini-ocr-core.js';
import { guardarCargaEsperaCore } from './core/guardar-carga-espera-core.js';
import { conHorario } from './core/horario-habil.js';
import { makeGetRoleDoc } from './core/interno-scope.js';
import { syncSapInvoices } from './core/invoice-sync-core.js';
// R01 Fase 2 (v1557-dev 2026-11-18): CFs callable que reemplazan el flow
// cliente-side de volverAListaEspera + waitlistUnificarOrden. Garantizan
// §42 via lock atómico. Hoy el frontend NO las invoca (migración queda
// para Fase 3); el deploy A hace las CFs disponibles en Cloud Run.
import { movePedidoToWaitlistCore } from './core/move-pedido-to-waitlist-core.js';
// v774 (2026-09-02): notif email al enviar oferta a SAP (pedido Mariano).
import { buildEmailContent, sendEmail, shouldNotify } from './core/notify-quotation-sent-core.js';
import { notifyWaitlistCreated } from './core/notify-waitlist-created-core.js';
import {
  cambianReservas,
  extractAffectedSkus,
  recalcSnapshotForSkus,
  recalcularVigentes,
} from './core/pedido-snapshot-core.js';
import { unaSolaLectura } from './core/pedidos-abiertos-core.js';
import { pedidosDelMesCore } from './core/pedidos-del-mes-core.js';
import { consultarPlanDemanda } from './core/plan-demanda-consulta-core.js';
import { correrReferenciaPlan } from './core/plan-demanda-nocturno-core.js';
import { plannerFastSync } from './core/planner-fast-sync-core.js';
import { resolverSugerencia } from './core/planner-ordenes-sueltas-core.js';
import { handleResendPlannerEmail } from './core/planner-resend-email-core.js';
// v1005 (2026-09-22): Planner Kanban — trigger email on column transition.
import { handlePlannerStageChanged } from './core/planner-stage-change-core.js';
// v939 (SecAudit Sprint 2 MED-15 VULN-L004+L015): rate limit para sapProxy
// + geminiOcrProxy. Contador atomico en Firestore rate_limits/{uid}.
// S04b PR-A (2026-11-04): gates de credenciales server-side (inertes en PR-A;
// el frontend todavia NO las invoca). Ver functions/core/auth-secrets-core.js.
import {
  checkAndIncrementRateLimit,
  checkAuthGateRateLimit,
  RATE_LIMITS,
  recordAuthGateResult,
} from './core/rate-limit-core.js';
import { consultarRecomendados } from './core/recomendados-consulta-core.js';
import { correrRecomendados, ESQUEMA_HISTORIAL } from './core/recomendados-nocturno-core.js';
import { pedirTexto } from './core/recomendados-textos-core.js';
// (incidente Federico 2026-11-20, v1568+): reconcile pedidos app_only con
// reason='sap_item_not_found_all_lines' cuando Mariano crea el alta SAP.
import { reconcileAppOnlyCore } from './core/reconcile-app-only-core.js';
// §63 (2026-10-23) v1442: endpoint único cross-vendor para los 2 flows que
// §61 (v1440) destrabó con rule abierta. Cierra el parche.
import { releaseAsigCore } from './core/release-asig-core.js';
// @google-cloud/firestore es pesado (~50 MB con gRPC/protobuf) y solo se
// usa dentro de dailyFirestoreBackup para instanciar FirestoreAdminClient.
// Cargarlo top-level exhausta el timeout de 10s del "backend spec analysis"
// del deploy de Firebase Functions. Lazy dynamic import inside la function.
import { relojGithubCore } from './core/reloj-github-core.js';
import { checkNewRendicionDuplicate } from './core/rendicion-duplicate-core.js';
// v1277 (2026-10-14): reparto manual por Pablo. Reemplaza progresivamente al
// FIFO automatico (que queda en paralelo durante Fase 1 para safety net).
import {
  applyRepartoManualCore,
  createIngresosRepartoFromDelta,
  debeBorrarIngresoVirtual,
  esIngresoTransito,
  reconcileRepartosFaltantes,
  revertSobreAsignadas,
} from './core/reparto-core.js';
// v1278 (2026-10-14): migracion ASIG → BO + create ingresos_reparto para
// SKUs con stock libre. Switchover al reparto manual.
// Cleanup biome 2026-11-19: import removido (nunca se usa post-switchover v1279
// — FIFO auto eliminado reemplazado por reparto manual). Si en el futuro se
// necesita, re-importar desde ./core/reparto-migration-core.js.
// E2 reparto-dep12 (2026-11-17): scanners dep 12 detrás de feature flag.
import {
  loadFeatureFlagsDoc,
  scanCancelledTransito,
  scanDep12ToDep11Transitions,
} from './core/reparto-transito-core.js';
// v1184 (2026-10-07): resuelve clientCardCode faltantes en pedidos (incident
// cowork — ~1570 lineas sin cliente_code en v_pedidos_lines).
import { handleResolvePedidoCardCode } from './core/resolve-pedido-cardcode-core.js';
import { actualizarResumenVentas, RESUMEN_DOC } from './core/resumen-ventas-core.js';
import { handleSapProxy } from './core/sap-proxy-core.js';
import { sesionReusada } from './core/sap-sesion-reusada.js';
import { sapGet, sapLogin, sapLogout, sapPost } from './core/sap-sl-client.js';
import { runSapSlHealthCheck } from './core/sap-sl-health-core.js';
import { acquireSession, releaseSession } from './core/sap-sl-session.js';
// v964 (2026-09-17): auto-cancel SQ expiradas (Fase B shadow + Fase C active).
import { runSqCancelExpired, runSqCancelManualBulk } from './core/sq-cancel-core.js';
import { codigosConMinusculas } from './core/stock-sku-lookup.js';
import { checkStockSyncStale } from './core/stock-sync-alert-core.js';
// §63 Fase 3 Capa 1 (2026-10-23 v1444): sync stock scheduled nativo
// (Cloud Scheduler via onSchedule, confiable vs GHA cron que saltea).
import { syncClientesAuto } from './core/sync-clientes-auto-core.js';
import { syncClientesSapCore } from './core/sync-clientes-sap-core.js';
import {
  parametrosBorrado,
  syncInvoicesBqIncrementalCore,
} from './core/sync-invoices-bq-incremental-core.js';
import { syncSapCatalogStockCore } from './core/sync-sap-catalog-stock-core.js';
import { handleSyncSapDocTotals } from './core/sync-sap-doc-totals-core.js';
import { syncSapOrders } from './core/sync-sap-orders-core.js';
import { handleSyncSapPayments } from './core/sync-sap-payments-core.js';
// v1053 (2026-09-24): detección SQs cerradas manualmente en SAP (Close Document).
import { syncSapQuotationClosures } from './core/sync-sap-quotation-closures-core.js';
import { registrarCorrida } from './core/sync-status-core.js';
import { handleTriggerRendicionesEmailManual } from './core/trigger-rendiciones-email-core.js';
// R01 Fase 2 (v1557-dev 2026-11-18): CF callable para unificar waitlists
// cross-vendor server-side (D12.2 Q4). Reemplaza waitlistUnificarOrden
// cliente-side. Hoy el frontend NO la invoca.
import { unifyWaitlistsCore } from './core/unify-waitlists-core.js';
// E10 §stock-servidor-atomico (2026-10-23)
import { updatePedidoLinesCore } from './core/update-pedido-lines-core.js';
import { refrescarVigentes } from './core/vigentes-bq-core.js';
// v1280 (2026-10-14): TTL 7d waitlists stock-asignado-batch.
import { expireStockAsignadoWaitlists } from './core/waitlist-ttl-core.js';
import { handleWaitlistValidate } from './core/waitlist-validate-core.js';

if (!getApps().length) initializeApp();

const SAP_SL_PASSWORD = defineSecret('SAP_SL_PASSWORD');
// v551: Gemini API key movida de Firestore (app_config/gemini) a Secret
// Manager. Antes la key era legible por cualquier @shimano user con
// DevTools. Ahora vive solo en el CF geminiOcrProxy.
const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');
// v774 (2026-09-02): app password de bot.shimano.pesca@gmail.com para
// notif SMTP al enviar ofertas a SAP. MISMO app password que usa
// send_rendiciones_email.py en GitHub Actions (GMAIL_APP_PASSWORD secret
// del repo) — copiar a Secret Manager con `gcloud secrets create ...`.
const GMAIL_APP_PASSWORD = defineSecret('GMAIL_APP_PASSWORD');
// v1116 (2026-09-30): Personal Access Token (fine-grained) para trigger
// del workflow send-rendiciones-email.yml manualmente desde el frontend.
// Scope: Actions: Write limitado al repo shimano-arg/app-vendedores.
// Setup: `gcloud secrets create GITHUB_DISPATCH_TOKEN --data-file=-` con el PAT.
// Luego IAM grant al SA de Compute (Firebase Functions).
const GITHUB_DISPATCH_TOKEN = defineSecret('GITHUB_DISPATCH_TOKEN');
// v829 (2026-09-08): password de SETUP WMS API para consultar estado de
// pedidos (movimientos de salida). Confirmado por Marcos (SETUP) 2026-09-08:
// mismo user sirve para prod (nur-integra) y sandbox (nur-prueba).
// v937 (2026-09-14, SecAudit Sprint 2 MED-12 VULN-301+711): redactado el
// valor literal de user/password que estaba en este comment. El secret
// vive en GCP Secret Manager (SETUP_API_PASSWORD) y se lee via
// SETUP_API_PASSWORD.value() dentro del CF setupGetMovimientos. El
// user "nur" era un secret weak (4 digitos) leaked en el codigo fuente
// del repo publico - cambiar a un password fuerte requiere coordinacion
// con SETUP/Marcos + rotar en Secret Manager. TODO Sprint 3.
// Ver setupGetMovimientos abajo + probe scripts en
// Desktop\SETUP-INTEGRACION\ para diagnostico empirico de la API.
const SETUP_API_PASSWORD = defineSecret('SETUP_API_PASSWORD');
// v830 (2026-09-08): cache in-memory del mapa {codigo_producto: 'B'|'F'} para
// clasificar cada movimiento por division sin re-consultar /GetProductos en
// cada request. Firebase Functions v2 mantiene la instancia warm ~15 min ->
// primer request tarda ~3s (fetch 10k productos), subsecuentes tardan ~1s.
// TTL 30 min por si SETUP agrega productos nuevos.
/** @type {Record<string, 'B'|'F'|'?'> | null} */
let setupProductosCache = null;
let setupProductosCacheAt = 0;
const REGION = 'southamerica-east1';
const PROJECT_ID = process.env.GCLOUD_PROJECT || 'app-vendedores-shimano';
const BACKUP_BUCKET = `${PROJECT_ID}-backups`;

/**
 * Callable sapProxy.
 * El cliente lo invoca con firebase.functions().httpsCallable('sapProxy')({endpoint, method, body}).
 * URL SL + companyDB + userName vienen del doc app_config/sap_integration
 * (no sensibles); la password viene del Secret Manager.
 */
export const sapProxy = onCall(
  {
    region: REGION,
    secrets: [SAP_SL_PASSWORD],
    // cors: true (default) permite que el framework responda el OPTIONS preflight
    // que el browser manda antes del POST cross-origin. Con cors: false el
    // preflight falla, el browser cachea el fallo, y los POST subsiguientes se
    // cuelgan indefinidamente en el SDK client-side sin ni siquiera llegar al server.
    cors: true,
    // v990 (2026-09-18, SecAudit run-1 HIGH #4): enforceAppCheck true.
    // v1003 (2026-09-21): rollback hotfix directo a false (no comprometido).
    // v1058 (2026-09-24): commit del rollback. Redeploys posteriores a v1003
    // reintrodujeron true → hoy 24/9 Pablo reportó "callable(functions/
    // unauthenticated)" al enviar ORDEN 228 desde Lista de Espera. 3 días
    // desde v1003 debería haber propagado el AppCheck pero sigue devolviendo
    // 401. Volver a false hasta que se investigue con tiempo la propagación
    // real de la registration reCAPTCHA v3 (ver reference_appcheck_throttle_24h
    // y feedback_appcheck_gcloud_diagnostic).
    enforceAppCheck: false,
  },
  async (request) => {
    const db = getFirestore();
    // v939 (SecAudit MED-15): rate limit ANTES de leer sapConfig/hacer login.
    // Un token comprometido no debe poder burnear reads de app_config ni
    // gastar SL sessions haciendo login+logout en loop.
    if (request.auth) {
      const rl = await checkAndIncrementRateLimit(
        { fbDb: db, log: (m, e) => console.log(m, e || {}) },
        request.auth.uid,
        'sapProxy',
        RATE_LIMITS.sapProxy.threshold,
        RATE_LIMITS.sapProxy.windowMs
      );
      if (!rl.allowed) {
        throw new HttpsError(
          'resource-exhausted',
          `sapProxy rate limit alcanzado (${rl.threshold}/hr). Reset: ${rl.resetAt}`
        );
      }
    }
    // Mejora de velocidad 4: las tres lecturas en paralelo (después del límite,
    // que sigue primero).
    const [sapCfgSnap, flagsSnap, rolSnap] = await Promise.all([
      db.doc('app_config/sap_integration').get(),
      db.doc('app_config/feature_flags').get(),
      request.auth ? db.doc(`roles/${request.auth.uid}`).get() : Promise.resolve(null),
    ]);
    const sapCfg = sapCfgSnap.data() || {};
    const sl = sapCfg.serviceLayer || {};
    const sesionLectura =
      (flagsSnap.data() || {}).sap_session_pool_disabled === true
        ? undefined
        : sesionReusada('sapProxyLectura');

    try {
      return await handleSapProxy(request.data, request.auth ? { uid: request.auth.uid } : null, {
        getUserRole: async () => ((rolSnap && rolSnap.data()) || {}).role || null,
        sesionLectura,
        fetch: globalThis.fetch,
        sapConfig: {
          url: sl.url,
          companyDB: sl.companyDB,
          userName: sl.username || sl.userName,
          password: SAP_SL_PASSWORD.value(),
        },
        log: (msg, extra) => console.log(msg, extra || {}),
      });
    } catch (e) {
      if (e && typeof e === 'object' && 'code' in e && 'message' in e) {
        const err = /** @type {{code: string, message: string}} */ (e);
        throw new HttpsError(/** @type {any} */ (err.code), err.message);
      }
      console.error('sapProxy unexpected error', e);
      throw new HttpsError('internal', 'Error interno sapProxy');
    }
  }
);

/**
 * dailyFirestoreBackup — cron 02:00 America/Argentina/Buenos_Aires.
 * Exporta Firestore a gs://<project>-backups/firestore/{YYYY-MM-DD}/.
 * Requiere que:
 *  1. Bucket destino exista (crear con `gcloud storage buckets create ...`).
 *  2. Service account default tenga `roles/datastore.importExportAdmin` +
 *     `roles/storage.objectAdmin` en el bucket.
 *  3. Cloud Scheduler + Firestore API habilitadas.
 * Alerta: configurar log-based metric sobre "dailyFirestoreBackup failed".
 */
/**
 * Envuelve una función programada para que deje su estado en el Panel de Control.
 * @param {string} nombre clave en SINCRONIZACIONES (src/pure/sync-status.js)
 * @param {() => Promise<import('./core/sync-status-core.js').ResultadoSync | void>} correr
 */
const conEstado = (nombre, correr) => async () => {
  await registrarCorrida({ db: getFirestore(), nombre }, correr);
};

/**
 * Mejora de velocidad 1, paso A: rearma la tabla client_applications_vigente
 * (versión actual de cada ficha) solo si hubo cambios; a las 23, siempre.
 * Ver functions/core/vigentes-bq-core.js.
 * Interruptor: app_config/feature_flags.vigentes_bq_disabled.
 */
export const refrescarVigentesBqCF = onSchedule(
  {
    region: REGION,
    schedule: 'every 60 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 0,
    maxInstances: 1,
    memory: '256MiB',
    timeoutSeconds: 300,
  },
  conEstado('vigentesBq', async () => {
    const db = getFirestore();
    const estadoRef = db.doc('app_config/vigentes_bq');
    const flagsSnap = await db.doc('app_config/feature_flags').get();
    const { BigQuery } = await import('@google-cloud/bigquery');
    const bq = new BigQuery({ projectId: 'app-vendedores-shimano' });
    const t0 = Date.now();
    const r = await refrescarVigentes({
      async consultar(sql) {
        const [filas] = await bq.query({ query: sql, location: 'southamerica-east1' });
        return filas.map((/** @type {any} */ f) => ({
          ultimo: f.ultimo?.value ?? f.ultimo ?? null,
        }));
      },
      leerEstado: async () => (await estadoRef.get()).data(),
      guardarEstado: (e) => estadoRef.set(e, { merge: true }).then(() => undefined),
      flags: flagsSnap.data() || {},
      nowMs: t0,
    });
    console.log('refrescarVigentesBqCF', { ...r, durMs: Date.now() - t0 });
    return r;
  })
);

/**
 * Resumen de ventas del mes para el tablero "Dashboard": lo recalcula cuando
 * entraron facturas o notas de crédito. Ver functions/core/resumen-ventas-core.js.
 * Interruptor: app_config/feature_flags.resumen_ventas_disabled.
 */
export const resumenVentasCF = onSchedule(
  {
    region: REGION,
    schedule: 'every 15 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 0,
    maxInstances: 1,
    memory: '256MiB',
    timeoutSeconds: 300,
  },
  conEstado('resumenVentas', async () => {
    const db = getFirestore();
    const estadoRef = db.doc(RESUMEN_DOC);
    const col = db.collection('sap_snapshot');
    const flagsSnap = await db.doc('app_config/feature_flags').get();
    const { BigQuery } = await import('@google-cloud/bigquery');
    const bq = new BigQuery({ projectId: 'app-vendedores-shimano' });
    const r = await actualizarResumenVentas({
      consultar: async (sql) => (await bq.query({ query: sql, location: 'southamerica-east1' }))[0],
      leerEstado: async () => (await estadoRef.get()).data(),
      guardarEstado: (e) => estadoRef.set(e, { merge: true }).then(() => undefined),
      leerResumenes: async (m) => {
        const qs = await col.where('anio', '==', m.anio).where('mes', '==', m.mes).get();
        return Object.fromEntries(qs.docs.map((/** @type {any} */ d) => [d.id, d.data()]));
      },
      guardarResumenes: async (cambios) => {
        const lote = db.batch();
        for (const [id, datos] of Object.entries(cambios))
          lote.set(
            col.doc(id),
            { ...datos, updatedAt: FieldValue.serverTimestamp() },
            { merge: true }
          );
        await lote.commit();
      },
      flags: flagsSnap.data() || {},
      nowMs: Date.now(),
    });
    console.log('resumenVentasCF', r);
    return r;
  })
);

/**
 * syncSapInvoicesToApp — scheduled cada 15 min (E2 del plan BO/ASIG).
 * En SHADOW MODE (default): lee Invoices SAP, resuelve lineage Invoice->SO->SQ,
 * matchea con pedidos-app por transferidoSAP.docEntry. NO modifica pedidos.
 * Escribe log de resultado a `sap_sync_log/{isoTimestamp}` para inspeccion.
 * Cursor persistido en `app_config/sap_sync_state.lastInvoiceDocEntry`.
 *
 * Modo se cambia editando `app_config/sap_sync_state.mode` a 'active' en E5.
 */
export const syncSapInvoicesToApp = onSchedule(
  {
    region: REGION,
    schedule: 'every 15 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 1,
    memory: '512MiB',
    timeoutSeconds: 300,
    secrets: [SAP_SL_PASSWORD],
  },
  conEstado('facturasPlanner', async () => {
    const db = getFirestore();
    const sapCfgSnap = await db.doc('app_config/sap_integration').get();
    const sapCfg = sapCfgSnap.data() || {};
    const sl = sapCfg.serviceLayer || {};
    if (!sl.url || !sl.companyDB) {
      console.warn('syncSapInvoicesToApp: sap_integration.serviceLayer incompleto, skip');
      return { ok: false, error: 'sin configurar' };
    }
    const result = await syncSapInvoices({
      fetch: globalThis.fetch,
      sapConfig: {
        url: sl.url,
        companyDB: sl.companyDB,
        userName: sl.username || sl.userName,
        password: SAP_SL_PASSWORD.value(),
      },
      fbDb: db,
      FieldValue,
      log: (msg, extra) => console.log(msg, extra || {}),
    });
    // Audit log: 1 doc por corrida. Retention se puede sumar despues (30d TTL).
    const logId = new Date().toISOString().replace(/[:.]/g, '-');
    await db
      .collection('sap_sync_log')
      .doc(logId)
      .set({
        ranAt: new Date().toISOString(),
        ...result,
      });
    console.log('syncSapInvoicesToApp summary', {
      mode: result.mode,
      invoicesRead: result.invoicesRead,
      matches: result.matches.length,
      orphans: result.orphans.length,
      errors: result.errors.length,
    });
    return { errores: result.errors.length, detalle: `${result.invoicesRead} facturas nuevas` };
  })
);

/**
 * Consulta rápida del Planner, cada minuto: solo órdenes, facturas y cobros
 * nuevos de SAP. Las revisiones completas de cada 15 minutos siguen igual.
 */
export const plannerFastSyncToApp = onSchedule(
  {
    region: REGION,
    schedule: 'every 1 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 0,
    maxInstances: 1,
    memory: '512MiB',
    timeoutSeconds: 55,
    secrets: [SAP_SL_PASSWORD],
  },
  // Mejora de velocidad 7: de noche y los domingos, cada 15 min (horario-habil.js).
  conHorario(
    { getDb: getFirestore, clave: 'plannerRapido', cadaMinFuera: 15 },
    conEstado('plannerRapido', async () => {
      const db = getFirestore();
      const [sapSnap, flagsSnap] = await Promise.all([
        db.doc('app_config/sap_integration').get(),
        db.doc('app_config/feature_flags').get(),
      ]);
      const sl = (sapSnap.data() || {}).serviceLayer || {};
      // Mejora de velocidad 4: una sesión de SAP reusada entre vueltas.
      const sesion =
        (flagsSnap.data() || {}).sap_session_pool_disabled === true
          ? undefined
          : sesionReusada('planner');
      if (!sl.url || !sl.companyDB) {
        console.warn('plannerFastSyncToApp: sap_integration.serviceLayer incompleto, skip');
        return { ok: false, error: 'sin configurar' };
      }
      const r = await plannerFastSync({
        fetch: globalThis.fetch,
        sapConfig: {
          url: sl.url,
          companyDB: sl.companyDB,
          userName: sl.username || sl.userName,
          password: SAP_SL_PASSWORD.value(),
        },
        fbDb: db,
        FieldValue,
        log: (msg, extra) => console.log(msg, extra || {}),
        sesion,
      });
      const leidas = r.facturas?.invoicesRead || 0;
      // Mismo registro que la revisión completa, solo si hubo facturas.
      if (leidas) {
        const ranAt = new Date().toISOString();
        await db
          .collection('sap_sync_log')
          .doc(ranAt.replace(/[:.]/g, '-'))
          .set({ ranAt, rapida: true, ...r.facturas });
      }
      if (r.ordenes || r.sugeridas || leidas || r.cobros || r.errores.length) {
        console.log('plannerFastSyncToApp summary', {
          ordenes: r.ordenes,
          sugeridas: r.sugeridas,
          facturas: leidas,
          cobros: r.cobros,
          errores: r.errores,
        });
      }
      return {
        errores: r.errores.length,
        detalle: `${r.ordenes || 0} órdenes, ${leidas} facturas, ${r.cobros || 0} cobros`,
      };
    })
  )
);

/**
 * Columna Depósito del Planner: lee la planilla de seguimiento de NUR y deja
 * en cada pedido en qué estado están sus remitos (core/deposito-nur-*.js).
 *
 * Apagada mientras `app_config/feature_flags.deposito_nur_lectura_enabled` no
 * sea true: no lee la planilla, no consulta SAP y no anota corridas.
 */
export const syncDepositoNurCF = onSchedule(
  {
    region: REGION,
    schedule: 'every 10 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 0,
    maxInstances: 1,
    memory: '512MiB',
    timeoutSeconds: 300,
    secrets: [SAP_SL_PASSWORD],
  },
  conHorario({ getDb: getFirestore, clave: 'depositoNur', cadaMinFuera: 60 }, async () => {
    const db = getFirestore();
    const flags = (await db.doc('app_config/feature_flags').get()).data() || {};
    if (flags.deposito_nur_lectura_enabled !== true) return;
    await conEstado('depositoNur', async () => {
      const [sapSnap, configSnap] = await Promise.all([
        db.doc('app_config/sap_integration').get(),
        db.doc(DEPOSITO_NUR_CONFIG).get(),
      ]);
      const sl = (sapSnap.data() || {}).serviceLayer || {};
      const { planillaId, cuenta } = configSnap.data() || {};
      if (!sl.url || !sl.companyDB || !planillaId || !cuenta) {
        return { ok: false, error: 'sin configurar' };
      }
      const r = await sincronizarDeposito({
        fetch: globalThis.fetch,
        sapConfig: {
          url: sl.url,
          companyDB: sl.companyDB,
          userName: sl.username || sl.userName,
          password: SAP_SL_PASSWORD.value(),
        },
        fbDb: db,
        leerPlanilla: () => leerPlanilla({ fetch: globalThis.fetch, planillaId, cuenta }),
        sesion: flags.sap_session_pool_disabled === true ? undefined : sesionReusada('depositoNur'),
        log: (msg, extra) => console.log(msg, extra || {}),
      });
      const { avisos, ...resumen } = r;
      if (r.cambiados || r.errores.length) {
        console.log('syncDepositoNurCF', {
          ...resumen,
          avisos: avisos.length,
          primerosAvisos: avisos.slice(0, 20),
        });
      }
      return {
        errores: r.errores.length,
        detalle:
          `${r.leidos} remitos, ${r.cambiados} con cambios, ${r.faltan + r.sinEnlace} por completar` +
          (r.ultimoCambioEl
            ? `. Último cambio en la planilla: ${new Date(r.ultimoCambioEl).toLocaleString(
                'es-AR',
                {
                  timeZone: 'America/Argentina/Buenos_Aires',
                  dateStyle: 'short',
                  timeStyle: 'short',
                }
              )}`
            : ''),
      };
    })();
  })
);

/** Un mail si la planilla de NUR pasa más de una hora de trabajo sin leerse. */
export const vigilarDepositoNurCF = onSchedule(
  {
    region: REGION,
    schedule: 'every 30 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 0,
    maxInstances: 1,
    memory: '256MiB',
    timeoutSeconds: 60,
    secrets: [GMAIL_APP_PASSWORD],
  },
  async () => {
    const user = 'bot.shimano.pesca@gmail.com';
    await vigilarDeposito({
      db: getFirestore(),
      enviar: (mail) =>
        nodemailer
          .createTransport({ service: 'gmail', auth: { user, pass: GMAIL_APP_PASSWORD.value() } })
          .sendMail({ from: user, ...mail, to: mail.to.join(', ') }),
    });
  }
);

/**
 * v1015 (2026-09-22): syncSapOrdersToApp — scheduled cada 60 min.
 * Cierra la columna "Pendiente de facturar" del Planner Kanban que estaba en 0
 * porque nadie escribia `transferidoSAP.orderDocEntry` en Firestore.
 *
 * v1028 (2026-09-22): schedule cambiado de 60min a 15min (match con
 * syncSapInvoicesToApp). Reporte Mariano: la latencia hasta 60min entre
 * "genero SO en SAP" y "aparece en el Planner" era demasiada para operar.
 *
 * Flujo:
 * 1. Lista pedidos con SQ en SAP (docEntry seteado) sin orderDocEntry aun.
 * 2. Enum /Orders desc paginado ($skip=0..500) y matchea via BaseType=23 + BaseEntry.
 * 3. Si hit -> update `transferidoSAP.orderDocEntry` + `orderSyncedAt`.
 *
 * Idempotente. Costo: 1 loop de ~25 GETs por corrida (500/20 default page).
 * NO tiene modo shadow — es un enrichment de campo nuevo, no reemplaza dato existente.
 */
export const syncSapOrdersToApp = onSchedule(
  {
    region: REGION,
    schedule: 'every 15 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 1,
    memory: '512MiB',
    timeoutSeconds: 300,
    secrets: [SAP_SL_PASSWORD],
  },
  conEstado('ordenes', async () => {
    const db = getFirestore();
    const sapCfgSnap = await db.doc('app_config/sap_integration').get();
    const sapCfg = sapCfgSnap.data() || {};
    const sl = sapCfg.serviceLayer || {};
    if (!sl.url || !sl.companyDB) {
      console.warn('syncSapOrdersToApp: sap_integration.serviceLayer incompleto, skip');
      return { ok: false, error: 'sin configurar' };
    }
    const result = await syncSapOrders({
      fetch: globalThis.fetch,
      sapConfig: {
        url: sl.url,
        companyDB: sl.companyDB,
        userName: sl.username || sl.userName,
        password: SAP_SL_PASSWORD.value(),
      },
      fbDb: db,
      log: (msg, extra) => console.log(msg, extra || {}),
    });
    console.log('syncSapOrdersToApp summary', result);
    return { errores: result.errors, detalle: `${result.hits} vinculadas de ${result.checked}` };
  })
);

/**
 * v1035 (2026-09-22): syncSapPaymentsToApp — scheduled cada hora.
 * Los cobros y facturas nuevos los aplica plannerFastSyncToApp cada minuto; esta
 * revisión completa recupera lo que esa no ve (ej. un cobro anulado).
 * Cierra la columna "Cobrado" del Planner Kanban que estaba vacía porque
 * nadie escribia `paidAmount` / `paidStatus` en Firestore.
 *
 * Flujo:
 * 1. Lista pedidos abiertos con `sapLinkage.appliedInvoiceDocEntries` no vacío.
 * 2. Pide a SAP DocTotal + PaidToDate solo de esas facturas, de a 20.
 * 3. Para cada pedido, suma invoicedAmount + paidAmount y calcula paidStatus.
 * 4. Escribe `pedidos/{id}` con { paidAmount, invoicedAmount, paidStatus }.
 *
 * paidStatus='paid' hace que `computeColumn` mueva el pedido a Cobrado
 * automatico. Ademas `invoicedAmount` fixea el error residual 9.8% de v1033.
 *
 * Idempotente.
 * NO tiene modo shadow — enrichment de fields nuevos, safe para deploy directo.
 */
export const syncSapPaymentsToApp = onSchedule(
  {
    region: REGION,
    schedule: 'every 60 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 1,
    memory: '512MiB',
    timeoutSeconds: 300,
    secrets: [SAP_SL_PASSWORD],
  },
  conEstado('cobros', async () => {
    const db = getFirestore();
    const sapCfgSnap = await db.doc('app_config/sap_integration').get();
    const sapCfg = sapCfgSnap.data() || {};
    const sl = sapCfg.serviceLayer || {};
    if (!sl.url || !sl.companyDB) {
      console.warn('syncSapPaymentsToApp: sap_integration.serviceLayer incompleto, skip');
      return { ok: false, error: 'sin configurar' };
    }
    const result = await handleSyncSapPayments({
      fetch: globalThis.fetch,
      sapConfig: {
        url: sl.url,
        companyDB: sl.companyDB,
        userName: sl.username || sl.userName,
        password: SAP_SL_PASSWORD.value(),
      },
      fbDb: db,
      log: (msg, extra) => console.log(msg, extra || {}),
    });
    console.log('syncSapPaymentsToApp summary', result);
    return {
      errores: result.errors,
      detalle: `${result.pedidosUpdated} actualizados de ${result.pedidosChecked}`,
    };
  })
);

/**
 * syncCarteraVendorScheduled (v1283, 2026-10-20).
 * Snapshot nightly 04:00 ART desde v_cartera_vendor BQ -> cartera_vendor/{vendorKey}.
 * Spec: docs/superpowers/specs/2026-10-20-cartera-vendor-analisis-design.md
 */
export const syncCarteraVendorScheduled = onSchedule(
  {
    schedule: '0 4 * * *',
    timeZone: 'America/Argentina/Buenos_Aires',
    region: 'southamerica-east1',
    memory: '512MiB',
    timeoutSeconds: 300,
  },
  conEstado('cartera', async () => {
    const { BigQuery } = await import('@google-cloud/bigquery');
    const bqClient = new BigQuery({ projectId: 'app-vendedores-shimano' });
    const fbDb = getFirestore();
    try {
      const r = await handleSyncCarteraVendor({ bqClient, fbDb, log: console.log });
      console.log('syncCarteraVendorScheduled summary', r);
    } catch (e) {
      console.error('syncCarteraVendorScheduled failed', e);
      throw e;
    }
  })
);

/**
 * v1087 (2026-09-29): syncSapDocTotalsToApp — scheduled cada 30 min.
 * Persiste el DocTotal REAL de las SQ/SO SAP en `pedido.sapDocTotal` para
 * que el Planner Kanban muestre exactamente lo mismo que SAP en las cards
 * de Oferta/Pending/Confirmado.
 *
 * Precedente MAXERA orden 204 (session 2026-09-29): el fix v1083 (sumar
 * lines.state='confirmed') asume que TODAS las líneas confirmed llegaron a
 * SAP. Cuando SAP tiene menos líneas (rechazo por catálogo, edición manual,
 * split BO post-envío), el Planner sobre-estima. La única fuente de verdad
 * del total es el DocTotal en SAP mismo.
 *
 * Complementa (no reemplaza) los otros syncs:
 *  - syncSapOrdersToApp (v1015): persiste orderDocEntry/orderDocNum (link SQ→SO)
 *  - syncSapPaymentsToApp (v1035): persiste invoicedAmount/paidAmount (Cobrado)
 *  - syncSapDocTotalsToApp (v1087): persiste sapDocTotal (Oferta/Pending)
 *
 * Costo: ~200 GETs/corrida (2 endpoints × LOOKAHEAD=2000 / page 20). Cada 30
 * min = 400 GETs/hr. Alineado con syncSapPaymentsToApp.
 *
 * Idempotente. Delta write (solo escribe si cambió). NO tiene modo shadow —
 * enrichment de field nuevo, safe.
 */
/**
 * §63 Fase 3 Capa 1 (2026-10-23 v1444) — syncSapCatalogStockCF
 *
 * Reemplaza progresivamente al cron del workflow sync-sap-catalog-stock.yml
 * (GHA). GHA scheduler saltea runs: el cron declara cada 5 min pero las
 * corridas efectivas son cada 2-5h (§60 nota prod 2026-10-23).
 *
 * Cloud Scheduler + onSchedule('every 5 minutes') corre con cadencia confiable.
 *
 * Rollout 2 días hábiles paralelo:
 *   - Esta CF + workflow Python GHA cron, ambos cada 5 min.
 *   - Ambos escriben `app_config/stock_snapshot` con campo nuevo `source`:
 *     'cf-scheduled' (esta CF) vs 'gha-cron' (workflow Python).
 *   - Al día 2, si CF cumplió 576 corridas sin huecos > 15 min, apagar cron
 *     GHA (dejar solo workflow_dispatch como respaldo manual).
 *
 * Alerta: si > 15 min sin corrida exitosa, escribe alerts/stock_sync_stale +
 * manda email a Mariano (max 1 email/hora, controlado por meta doc).
 *
 * Costo: ~288 corridas/día; <$0.50/mes (ver design doc §5).
 *
 * Rollback: borrar export + redeploy. Workflow GHA sigue cubriendo cadencia.
 */
export const syncSapCatalogStockCF = onSchedule(
  {
    region: REGION,
    schedule: 'every 5 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 1,
    // 512MiB no alcanza desde el 16/12/2026: páginas de 500 y dos listas a la vez.
    memory: '1GiB',
    timeoutSeconds: 300,
    secrets: [SAP_SL_PASSWORD, GMAIL_APP_PASSWORD],
  },
  // Mejora de velocidad 7: de noche y los domingos, cada 20 min. No más: si SAP no
  // responde al confirmar, commitPedidoCF usa esta foto solo si tiene menos de 30 min.
  conHorario(
    { getDb: getFirestore, clave: 'stock', cadaMinFuera: 20 },
    conEstado('stock', async () => {
      const db = getFirestore();
      const sapCfgSnap = await db.doc('app_config/sap_integration').get();
      const sapCfg = sapCfgSnap.data() || {};
      const sl = sapCfg.serviceLayer || {};
      if (!sl.enabled) {
        console.warn('syncSapCatalogStockCF: serviceLayer.enabled=false, skip');
        return { ok: false, error: 'sin configurar' };
      }
      if (!sl.url || !sl.companyDB) {
        console.warn('syncSapCatalogStockCF: sap_integration.serviceLayer incompleto, skip');
        return { ok: false, error: 'sin configurar' };
      }
      const sapConfig = {
        url: sl.url,
        companyDB: sl.companyDB,
        userName: sl.username || sl.userName,
        password: SAP_SL_PASSWORD.value(),
        fetch: globalThis.fetch,
      };
      const result = await syncSapCatalogStockCore({
        fbDb: db,
        sapConfig,
        log: (msg, extra) => console.log(msg, extra || {}),
        source: 'cf-scheduled',
        FieldValue, // v1502 §60: para serverTimestamp en sync-bp-pesca-core.
      });
      console.log('syncSapCatalogStockCF summary', {
        ok: result.ok,
        itemsSynced: result.itemsSynced,
        withStock: result.withStock,
        durationMs: result.durationMs,
        slRequests: result.slRequests,
        backorderComputedByCF: result.backorderComputedByCF,
        backorderSkuCount: result.backorderSkuCount,
        backorderSlRequests: result.backorderSlRequests,
        errors: result.errors,
      });

      // Alerta si stale (típicamente no dispara acá porque recién escribimos).
      // Útil cuando esta corrida FALLÓ: la alerta leerá el updatedAt viejo.
      try {
        const nodemailerMod = await import('nodemailer');
        const nodemailer = nodemailerMod.default || nodemailerMod;
        await checkStockSyncStale({
          fbDb: db,
          now: () => Date.now(),
          log: (msg) => console.log('[alert]', msg),
          sendEmail: async ({ to, subject, text }) => {
            const transporter = nodemailer.createTransport({
              service: 'gmail',
              auth: {
                user: 'bot.shimano.pesca@gmail.com',
                pass: GMAIL_APP_PASSWORD.value(),
              },
            });
            await transporter.sendMail({
              from: 'bot.shimano.pesca@gmail.com',
              to,
              subject,
              text,
            });
          },
        });
      } catch (e) {
        console.warn('syncSapCatalogStockCF alert check fallo', (e && e.message) || e);
      }
      return {
        ok: result.ok,
        error: result.errors[0],
        errores: result.errors.length,
        detalle: `${result.itemsSynced} artículos, ${result.withStock} con stock`,
      };
    })
  )
);

/**
 * syncInvoicesBqIncrementalCF — facturas y notas de crédito SAP → BigQuery
 * cada 5 minutos, solo lo que SAP tocó desde ayer (DELETE+INSERT por
 * doc_entry en una transacción). El workflow GHA sync-sap-to-bigquery.yml
 * sigue haciendo el full sync del resto de las tablas; ver el JSDoc del core.
 *
 * Interruptor: app_config/feature_flags.invoices_bq_incremental_disabled=true
 * Borrado por rango (mejora 2): feature_flags.invoices_bq_borrado_rango_disabled=true
 * vuelve al borrado con subconsulta, sin redeploy.
 * hace que la corrida no haga nada.
 * Estado de la última corrida: app_config/invoices_bq_sync.
 * Requiere que la cuenta de servicio de runtime tenga BigQuery Data Editor
 * sobre el dataset shimano_app y BigQuery Job User en el proyecto.
 *
 * Rollback: borrar la función (firebase functions:delete
 * syncInvoicesBqIncrementalCF --region southamerica-east1) o prender el
 * interruptor. El full sync GHA sigue cubriendo como antes.
 */
export const syncInvoicesBqIncrementalCF = onSchedule(
  {
    region: REGION,
    schedule: 'every 5 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 0,
    memory: '512MiB',
    timeoutSeconds: 240,
    secrets: [SAP_SL_PASSWORD],
  },
  conEstado('facturasBq', async () => {
    const db = getFirestore();
    const flagsSnap = await db.doc('app_config/feature_flags').get();
    const flags = flagsSnap.data() || {};
    if (flags.invoices_bq_incremental_disabled === true) {
      console.log('syncInvoicesBqIncrementalCF: interruptor apagado, skip');
      return { ok: false, error: 'apagada a mano' };
    }
    const sapCfgSnap = await db.doc('app_config/sap_integration').get();
    const sl = (sapCfgSnap.data() || {}).serviceLayer || {};
    if (!sl.enabled || !sl.url || !sl.companyDB) {
      console.warn('syncInvoicesBqIncrementalCF: serviceLayer deshabilitado o incompleto, skip');
      return { ok: false, error: 'sin configurar' };
    }
    const { BigQuery } = await import('@google-cloud/bigquery');
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const BQ_LOCATION = 'southamerica-east1';
    const bqClient = new BigQuery({ projectId: 'app-vendedores-shimano' });
    const dataset = bqClient.dataset('shimano_app');
    const bq = {
      /** @param {string} table */
      async getSchema(table) {
        const [meta] = await dataset.table(table).getMetadata();
        return (meta.schema && meta.schema.fields) || [];
      },
      /** @param {string} table */
      async getVersion(table) {
        const [meta] = await dataset.table(table).getMetadata();
        return String(meta.lastModifiedTime || '');
      },
      /** @param {string} table @param {any[]} schema @param {any[]} rows */
      async loadTruncate(table, schema, rows) {
        const file = path.join(os.tmpdir(), `${table}-${Date.now()}.ndjson`);
        await fs.writeFile(file, rows.map((r) => JSON.stringify(r)).join('\n'));
        try {
          await dataset.table(table).load(file, {
            sourceFormat: 'NEWLINE_DELIMITED_JSON',
            writeDisposition: 'WRITE_TRUNCATE',
            createDisposition: 'CREATE_IF_NEEDED',
            schema: { fields: schema },
            location: BQ_LOCATION,
          });
        } finally {
          await fs.rm(file, { force: true });
        }
      },
      /**
       * @param {string} sql
       * @param {Record<string, any>} [params] ids (INT64[]), desde/hasta (DATE)
       */
      async query(sql, params) {
        const [job] = await bqClient.createQueryJob({
          query: sql,
          location: BQ_LOCATION,
          // Fechas con BigQuery.date(): como texto viajaban vacías (ver parametrosBorrado).
          ...parametrosBorrado(BigQuery, params),
        });
        const [rows] = await job.getQueryResults();
        const bytes = Number(job.metadata?.statistics?.totalBytesBilled || 0);
        if (/^\s*BEGIN TRANSACTION/.test(sql))
          console.log('syncInvoicesBqIncrementalCF upsert', {
            porRango: !!params,
            totalBytesBilled: bytes,
            mib: Math.round(bytes / 1048576),
          });
        return rows;
      },
    };
    const estadoRef = db.doc('app_config/invoices_bq_sync');
    const { memoria, ...result } = await syncInvoicesBqIncrementalCore({
      memoria: ((await estadoRef.get()).data() || {}).memoria,
      sapConfig: {
        url: sl.url,
        companyDB: sl.companyDB,
        userName: sl.username || sl.userName,
        password: SAP_SL_PASSWORD.value(),
        fetch: globalThis.fetch,
      },
      acquireSession,
      releaseSession,
      bq,
      borradoPorRango: flags.invoices_bq_borrado_rango_disabled !== true,
      log: (msg, extra) => console.log(msg, extra || {}),
    });
    const nowIso = new Date().toISOString();
    const estado = {
      lastRunAt: nowIso,
      ...(result.ok ? { lastOkAt: nowIso } : {}),
      lastResult: result,
      memoria,
    };
    // mergeFields reemplaza cada campo entero; con merge, las huellas viejas
    // se acumularían para siempre.
    await estadoRef.set(estado, { mergeFields: Object.keys(estado) });
    console.log('syncInvoicesBqIncrementalCF summary', result);
    if (!result.ok) {
      // Que la corrida figure como fallida en Cloud Logging/Scheduler.
      throw new Error(`syncInvoicesBqIncrementalCF errores: ${result.errors.join(' | ')}`);
    }
    const filas = Object.values(result.perEntity || {}).reduce((n, e) => n + (e.merged || 0), 0);
    return { detalle: `${filas} documentos escritos` };
  })
);

/**
 * relojGithubCF — pone la hora de los trabajos que corren en GitHub Actions
 * (recarga de BigQuery, controles diarios y correos) y anota cómo salieron.
 * Los horarios están en core/reloj-github-core.js.
 *
 * Interruptor: app_config/feature_flags.reloj_github_disabled=true.
 * Rollback: apagar el interruptor y devolver el `schedule` a los workflows.
 */
export const relojGithubCF = onSchedule(
  {
    region: REGION,
    schedule: 'every 5 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 0,
    maxInstances: 1,
    memory: '256MiB',
    timeoutSeconds: 240,
    secrets: [GITHUB_DISPATCH_TOKEN],
  },
  conEstado('relojGithub', async () => {
    const db = getFirestore();
    const flags = (await db.doc('app_config/feature_flags').get()).data() || {};
    if (flags.reloj_github_disabled === true) return { ok: false, error: 'apagado a mano' };
    const r = await relojGithubCore({
      db,
      fetch: globalThis.fetch,
      githubToken: GITHUB_DISPATCH_TOKEN.value(),
      log: (msg, extra) => console.log(msg, extra || {}),
    });
    if (r.arrancados.length || r.errores) console.log('relojGithubCF', r);
    return r;
  })
);

/**
 * v1535 (APP-02) — syncClientesSapCF: boton "Sincronizar con SAP" del Master
 * de Clientes. Corre a pedido el sync de clientes SAP → app que ya existe
 * (syncBpPesca) para que un cliente recien creado en SAP aparezca en el master
 * sin esperar la corrida programada.
 *
 * Wrapper fino (CLAUDE.md §7): la logica vive en core/sync-clientes-sap-core.js
 * (rol admin/gerente leido de roles/{uid}, lock compartido con
 * syncSapCatalogStockCF, forceWrite=true, operations_log). Las credenciales SAP
 * quedan del lado servidor (secret SAP_SL_PASSWORD).
 *
 * Respuesta: {ok, nuevos, actualizados, total, durationMs} | {ok:false, code}.
 * Rollback: borrar este export + redeploy (el resto del sync no depende).
 */
export const syncClientesSapCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    memory: '512MiB',
    timeoutSeconds: 300,
    secrets: [SAP_SL_PASSWORD],
  },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    const db = getFirestore();
    try {
      return await syncClientesSapCore(
        {
          fbDb: db,
          FieldValue,
          getUserRole: async (/** @type {string} */ uid) => {
            const snap = await db.collection('roles').doc(uid).get();
            const d = snap.exists ? snap.data() || {} : {};
            return { role: d.role };
          },
          loadSapConfig: async () => {
            const snap = await db.doc('app_config/sap_integration').get();
            const sl = (snap.data() || {}).serviceLayer || {};
            if (!sl.enabled || !sl.url || !sl.companyDB) return null;
            return {
              url: sl.url,
              companyDB: sl.companyDB,
              userName: sl.username || sl.userName || '',
              password: SAP_SL_PASSWORD.value(),
              fetch: globalThis.fetch,
            };
          },
          log: (/** @type {string} */ m, /** @type {any} */ extra) => console.log(m, extra || {}),
        },
        { auth, data: req.data || {} }
      );
    } catch (e) {
      if (e instanceof HttpsError) throw e;
      const code = e && /** @type {any} */ (e).code;
      if (code === 'unauthenticated' || code === 'permission-denied') {
        throw new HttpsError(code, /** @type {any} */ (e).message || 'sin permiso');
      }
      console.error('syncClientesSapCF unexpected error', e);
      throw new HttpsError('internal', 'sincronizacion de clientes fallo');
    }
  }
);

/**
 * Clientes de SAP → app, cada 15 minutos. Trae solo los que SAP modificó desde
 * ayer; si no hay cambios no lee fichas de clientes. Ver sync-clientes-auto-core.js.
 */
export const syncClientesSapScheduled = onSchedule(
  {
    region: REGION,
    schedule: 'every 15 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 0,
    maxInstances: 1,
    memory: '512MiB',
    timeoutSeconds: 300,
    secrets: [SAP_SL_PASSWORD],
  },
  conEstado('clientes', async () => {
    const db = getFirestore();
    const sl = ((await db.doc('app_config/sap_integration').get()).data() || {}).serviceLayer || {};
    if (!sl.enabled || !sl.url || !sl.companyDB) {
      return { ok: false, error: 'sin configurar' };
    }
    const r = await syncClientesAuto({
      fbDb: db,
      FieldValue,
      sapConfig: {
        url: sl.url,
        companyDB: sl.companyDB,
        userName: sl.username || sl.userName,
        password: SAP_SL_PASSWORD.value(),
        fetch: globalThis.fetch,
      },
      log: (msg, extra) => console.log(msg, extra || {}),
    });
    console.log('syncClientesSapScheduled summary', r);
    return {
      ok: r.ok,
      error: r.error,
      detalle: r.omitida
        ? 'salteada: había otra en curso'
        : `${r.nuevos} nuevos, ${r.confirmados + r.actualizados} actualizados`,
    };
  })
);

export const syncSapDocTotalsToApp = onSchedule(
  {
    region: REGION,
    schedule: 'every 30 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 1,
    memory: '512MiB',
    timeoutSeconds: 300,
    secrets: [SAP_SL_PASSWORD],
  },
  conEstado('importes', async () => {
    const db = getFirestore();
    const sapCfgSnap = await db.doc('app_config/sap_integration').get();
    const sapCfg = sapCfgSnap.data() || {};
    const sl = sapCfg.serviceLayer || {};
    if (!sl.url || !sl.companyDB) {
      console.warn('syncSapDocTotalsToApp: sap_integration.serviceLayer incompleto, skip');
      return { ok: false, error: 'sin configurar' };
    }
    const result = await handleSyncSapDocTotals({
      fetch: globalThis.fetch,
      sapConfig: {
        url: sl.url,
        companyDB: sl.companyDB,
        userName: sl.username || sl.userName,
        password: SAP_SL_PASSWORD.value(),
      },
      fbDb: db,
      log: (msg, extra) => console.log(msg, extra || {}),
    });
    console.log('syncSapDocTotalsToApp summary', result);
    return {
      errores: result.errors,
      detalle: `${result.pedidosUpdated} actualizados de ${result.pedidosChecked}`,
    };
  })
);

/**
 * v1053 (2026-09-24): syncSapQuotationClosuresToApp — scheduled cada 15 min.
 * Cierra pedidos-app cuyas SQs fueron cerradas manualmente en SAP (Close
 * Document, sin cancel ni conversion). Antes de v1053, esos pedidos quedaban
 * pineados en la columna "Oferta" del Planner Kanban indefinidamente porque
 * `syncSapOrdersToApp` solo detecta conversión SQ→SO (BaseType=23), no cierre
 * manual.
 *
 * Precedente: 2026-09-23 Mariano reportó 4 casos (SQs 2000123 Peralta, 2000155
 * Fatechi, 2000220/2000221 Desiata). Fix manual con
 * scripts/close-manual-sap-sqs-2026-09-23.cjs. Este CF automatiza la detección.
 *
 * Idempotente. Pide a SAP solo las ofertas de pedidos candidatos, más una
 * verificación dirigida por cada una cerrada. FAIL-SAFE: NumAtCard solo
 * encuentra candidatos; el core exige BaseType/BaseEntry/BaseLine y deja en
 * reintento cualquier consulta incompleta antes de cerrar manualmente.
 */
export const syncSapQuotationClosuresToApp = onSchedule(
  {
    region: REGION,
    schedule: 'every 15 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 1,
    memory: '512MiB',
    timeoutSeconds: 300,
    secrets: [SAP_SL_PASSWORD],
  },
  conEstado('ofertasCerradas', async () => {
    const db = getFirestore();
    const sapCfgSnap = await db.doc('app_config/sap_integration').get();
    const sapCfg = sapCfgSnap.data() || {};
    const sl = sapCfg.serviceLayer || {};
    if (!sl.url || !sl.companyDB) {
      console.warn('syncSapQuotationClosuresToApp: sap_integration.serviceLayer incompleto, skip');
      return { ok: false, error: 'sin configurar' };
    }
    const result = await syncSapQuotationClosures({
      fetch: globalThis.fetch,
      sapConfig: {
        url: sl.url,
        companyDB: sl.companyDB,
        userName: sl.username || sl.userName,
        password: SAP_SL_PASSWORD.value(),
      },
      fbDb: db,
      // v1102: FieldValue.delete() para el race-victim repair.
      FieldValue,
      log: (msg, extra) => console.log(msg, extra || {}),
    });
    console.log('syncSapQuotationClosuresToApp summary', result);
    return {
      errores: result.errors,
      detalle: `${result.closedInApp} cerradas de ${result.checked}`,
    };
  })
);

/**
 * onPedidoWriteRecalcSnapshot — trigger on-write pedidos/{id} (E3 del plan BO/ASIG).
 * HYBRID MODE: coexiste con SAP-source (sync_sap_to_firestore.py:571-642).
 * Escribe keys paralelos backorderBySkuApp / asigBySkuApp / asigByClientSkuApp:
 *   - Modo shadow (default): a app_config/stock_snapshot_shadow_v3
 *   - Modo active (E5): a app_config/stock_snapshot (sin pisar keys SAP-source)
 * Modo se cambia via app_config/sap_sync_state.mode (mismo flag que E2).
 */
export const onPedidoWriteRecalcSnapshot = onDocumentWritten(
  {
    region: REGION,
    document: 'pedidos/{pedidoId}',
    retry: false,
    // v1583 §108 (2026-11-25): bump 256MiB → 512MiB. Discovery Stack midió
    // 113 OOM/24h sobre 256MiB — misma causa que el bump de commitPedidoCF a
    // 512MiB post-v1405 (§7 lee pedidos abiertos en memoria). Con 512MiB se
    // absorbe el pico y las reservas que dependen del snapshot no quedan
    // stale. Root cause (query completa de pedidos abiertos) queda para
    // tarea aparte: ver STACK_00_DISCOVERY_BASELINE §2.5 + §3.2 #1.
    memory: '512MiB',
    timeoutSeconds: 60,
  },
  async (event) => {
    const beforeData = event.data?.before?.data() ?? null;
    const afterData = event.data?.after?.data() ?? null;
    const affectedSkus = extractAffectedSkus(beforeData, afterData);
    if (!affectedSkus.size) return; // pedido sin lines app-source relevantes
    if (!cambianReservas(beforeData, afterData)) return;
    const db = getFirestore();
    const r = await recalcSnapshotForSkus(
      { fbDb: db, FieldValue, log: (msg, extra) => console.log(msg, extra || {}) },
      affectedSkus
    );
    console.log('onPedidoWriteRecalcSnapshot done', {
      pedidoId: event.params.pedidoId,
      mode: r.mode,
      skus: r.skusRecalculated,
      snapshotDoc: r.snapshotDoc,
    });
  }
);

/**
 * v750 (2026-08-31): onPedidoWriteTrackAsigTransitions - trigger on-write
 * pedidos/{id} para trackear transiciones de state en lines que involucran
 * ASIG. Escribe records a asig_transitions/{auto-id} para analytics mes-a-mes.
 *
 * Objetivo negocio (pedido Mariano): al fin de cada mes poder ver de las
 * unidades que estaban en ASIG, cuantas se concretaron (confirmed/invoiced)
 * vs se eliminaron (cancelled/recycled), para evaluar ROI del flow backorder.
 *
 * Logica pura en functions/core/asig-transitions-core.js (testeable sin CF).
 * Este wrapper solo hace plumbing: extraer before/after, llamar detect + write.
 * Fire-and-forget: si falla no propaga (retry:false) para no bloquear otros
 * triggers en el mismo evento.
 */
export const onPedidoWriteTrackAsigTransitions = onDocumentWritten(
  {
    region: REGION,
    document: 'pedidos/{pedidoId}',
    retry: false,
    memory: '256MiB',
    timeoutSeconds: 30,
  },
  async (event) => {
    try {
      const beforeData = event.data?.before?.data() ?? null;
      const afterData = event.data?.after?.data() ?? null;
      const transitions = detectAsigTransitions(event.params.pedidoId, beforeData, afterData);
      if (!transitions.length) return;
      const db = getFirestore();
      const n = await writeTransitionsBatch(
        { fbDb: db, FieldValue, log: (msg, extra) => console.log(msg, extra || {}) },
        transitions
      );
      console.log('onPedidoWriteTrackAsigTransitions done', {
        pedidoId: event.params.pedidoId,
        written: n,
      });
    } catch (e) {
      console.error('onPedidoWriteTrackAsigTransitions error', {
        pedidoId: event.params.pedidoId,
        error: e?.message || String(e),
      });
      // No relanzar - fire-and-forget para no bloquear otros triggers.
    }
  }
);

/**
 * v774 (2026-09-02): onQuotationSentNotify — trigger on-write pedidos/{id}
 * que envia email a santiago.beron@shimano.uy cuando un pedido efectivamente
 * se envia como Sales Quotation a SAP (transferidoSAP.docNum de null a valor
 * Y via='service_layer_auto', excluye 'app_only' que NO va a SAP).
 *
 * Pedido explicito Mariano: cada oferta que ingrese desde la app a SAP debe
 * generar notificacion automatica para tracking de Santiago Beron.
 *
 * Idempotencia: solo dispara cuando docNum pasa de null a valor. Si el
 * pedido se actualiza N veces despues sin tocar transferidoSAP, no reenvia.
 * Si se limpia (volverAPendientes) y vuelve, si notifica (comportamiento
 * esperado: re-envio del pedido).
 *
 * Fire-and-forget: falla del SMTP no rompe nada, solo se loguea.
 *
 * REQUIERE: secret GMAIL_APP_PASSWORD cargado en Secret Manager. Copiar
 * desde el GitHub Actions secret con:
 *   gcloud secrets create GMAIL_APP_PASSWORD --data-file=- \
 *     --replication-policy=automatic --project=app-vendedores-shimano
 *   (pegar el password de 16 chars y Ctrl+D)
 * Y darle acceso al SA de Functions:
 *   gcloud secrets add-iam-policy-binding GMAIL_APP_PASSWORD \
 *     --member=serviceAccount:<sa>@app-vendedores-shimano.iam.gserviceaccount.com \
 *     --role=roles/secretmanager.secretAccessor
 */
export const onQuotationSentNotify = onDocumentWritten(
  {
    region: REGION,
    document: 'pedidos/{pedidoId}',
    retry: false,
    memory: '256MiB',
    timeoutSeconds: 30,
    secrets: [GMAIL_APP_PASSWORD],
  },
  async (event) => {
    try {
      const beforeData = /** @type {any} */ (event.data?.before?.data() ?? null);
      const afterData = /** @type {any} */ (event.data?.after?.data() ?? null);
      if (!shouldNotify(beforeData, afterData)) return;

      const { subject, text, html } = buildEmailContent(event.params.pedidoId, afterData);

      // Lazy import de nodemailer para no cargarlo si el trigger no dispara.
      const nodemailerMod = await import('nodemailer');
      const nodemailer = nodemailerMod.default || nodemailerMod;

      const result = await sendEmail(
        {
          nodemailer,
          gmailUser: 'bot.shimano.pesca@gmail.com',
          gmailAppPassword: GMAIL_APP_PASSWORD.value(),
          recipient: 'santiago.beron@shimano.uy',
        },
        subject,
        text,
        html
      );
      if (result.ok) {
        console.log('onQuotationSentNotify email enviado', {
          pedidoId: event.params.pedidoId,
          docNum: afterData?.transferidoSAP?.docNum,
          cliente: afterData?.clientName,
        });
      } else {
        console.error('onQuotationSentNotify FAIL email', {
          pedidoId: event.params.pedidoId,
          error: result.error,
        });
      }
    } catch (e) {
      console.error('onQuotationSentNotify error', {
        pedidoId: event.params.pedidoId,
        error: e?.message || String(e),
      });
    }
  }
);

/**
 * v818 (2026-09-07): auto-envio de pedidos confirmed a SAP.
 *
 * Firestore trigger sobre pedidos/{pedidoId}. Detecta transiciones a
 * stage='confirmed' sin transferidoSAP y las envia como Sales Quotation
 * via Service Layer. Server-side, corre 24/7 — no depende de sesion admin.
 *
 * Guards + idempotencia:
 * - isEligibleForAutoSend: transicion real a confirmed (before.stage != confirmed).
 * - Lock cross-session TTL 300s (evita doble-envio con el auto-send client-side).
 * - Doble-check transferidoSAP en transaccion post-createQuotation.
 *
 * Config runtime:
 * - Region: southamerica-east1 (mismo que SAP proxy).
 * - Memory 512 MiB: SL login+POST+logout con parsing JSON.
 * - Timeout 120s: SL response puede tardar 30-60s con network variance.
 * - retry: false (single attempt). Errores permanentes (400 SAP business
 *   logic) no deben retry-storm. Errores transitorios (SL 500, timeout) los
 *   maneja el auto-send client-side de fallback cuando admin abre la app.
 * - secrets: [SAP_SL_PASSWORD] — mismo secret que sapProxy.
 *
 * NO ejecuta si sapConfig no esta cargado en Firestore (skip silencioso).
 */
export const onPedidoConfirmedSendToSap = onDocumentWritten(
  {
    region: REGION,
    document: 'pedidos/{pedidoId}',
    retry: false,
    memory: '512MiB',
    timeoutSeconds: 120,
    secrets: [SAP_SL_PASSWORD],
  },
  async (event) => {
    const pedidoId = event.params.pedidoId;
    try {
      const beforeData = /** @type {any} */ (event.data?.before?.data() ?? null);
      const afterData = /** @type {any} */ (event.data?.after?.data() ?? null);
      if (!afterData) return; // doc deleted, nada que hacer

      // Load sap config (url, companyDB, userName). El password viene del Secret.
      const db = getFirestore();
      const sapCfgSnap = await db.doc('app_config/sap_integration').get();
      if (!sapCfgSnap.exists) {
        console.log('onPedidoConfirmedSendToSap skip: app_config/sap_integration no existe');
        return;
      }
      const sapCfgData = sapCfgSnap.data() || {};
      const sl = sapCfgData.serviceLayer || {};
      // v999 (2026-09-21) HOTFIX: fallback sl.username || sl.userName.
      // El doc Firestore app_config/sap_integration tiene el field como
      // `username` (lowercase), no `userName` (camelCase). Todas las demas
      // lecturas del sapConfig en este archivo (lineas 150, 209, 833, 875, 961)
      // usan `sl.username || sl.userName` pero esta unica no. Resultado: el
      // trigger detectaba sapConfig incompleto -> skip -> NUNCA envio pedidos
      // a SAP desde su creacion. Los pedidos igual llegaban porque el
      // client-side sap-auto-send-listener.js cubria cuando algun admin estaba
      // con la app abierta. Reporte 2026-09-21 09:31 ART: pedido MARCELO
      // BOSCHETTO fallo por Firebase Auth token expirado en el client-side;
      // trigger auto server-side habria sido el fallback pero estaba roto.
      const sapConfig = {
        url: sl.url || '',
        companyDB: sl.companyDB || '',
        userName: sl.username || sl.userName || '',
        password: SAP_SL_PASSWORD.value(),
      };
      if (!sapConfig.url || !sapConfig.companyDB || !sapConfig.userName || !sapConfig.password) {
        console.log('onPedidoConfirmedSendToSap skip: sapConfig incompleto');
        return;
      }
      // v1004 (2026-09-22): appSeriesId (DocSeries "APP") desde app_config.
      // El flow client-side (sap-service-layer.js:441) ya seteaba
      // `payload.Series = seriesId` pero el CF nunca lo pasaba -> SAP aplicaba
      // DocSeries default del user SL, que en produccion es una serie Bike
      // -> pedidos Pesca terminaban clasificados como BIKE. Bug latente v818
      // pero invisible hasta v999 que arreglo el userName y activo el CF.
      // Reporte 2026-09-22: cross-BU Pesca->Bike en SAP.
      const appSeriesIdRaw = sapCfgData.appSeriesId;
      const appSeriesId =
        appSeriesIdRaw !== undefined && appSeriesIdRaw !== null && appSeriesIdRaw !== ''
          ? parseInt(String(appSeriesIdRaw), 10)
          : null;
      // v1005 (2026-09-22): FAIL-CLOSE. Si appSeriesId no esta configurado
      // (missing/null/NaN), el CF NO manda el pedido a SAP. Sin esta guarda,
      // el CF mandaria sin Series -> SAP aplicaria default del user SL ->
      // cross-BU silencioso (bug v1004 puede reaparecer si admin borra el
      // config). El pedido queda pending con transferError visible en la
      // card de Confirmados; admin arregla config y reenvia manual via
      // batch handler "Carga a SAP".
      if (!Number.isFinite(appSeriesId)) {
        console.error('onPedidoConfirmedSendToSap SKIP: appSeriesId no configurado', {
          pedidoId,
          appSeriesIdRaw,
          cliente: afterData.clientName,
        });
        try {
          await db.doc(`pedidos/${pedidoId}`).update({
            transferError: {
              message:
                'appSeriesId no configurado en app_config/sap_integration. Config admin -> panel SAP.',
              at: new Date().toISOString(),
              via: 'cf_auto',
              attemptedBy: 'cf-auto',
            },
          });
        } catch (_) {
          /* swallow: si el pedido fue borrado o hay otro race, seguimos */
        }
        return;
      }

      // Cargar mappings sap_clients/sap_products/sap_vendors para resolvers.
      // Los VDE confirman con clientCardCode ya persistido en el pedido, asi
      // que el mapping de clientes es fallback. Products es fallback tambien
      // (auto-resolve leading zeros funciona para la mayoria).
      /** @type {Map<string, string>} */
      const sapClients = new Map();
      /** @type {Map<string, string>} */
      const sapProducts = new Map();
      /** @type {Map<string, number>} */
      const sapVendors = new Map();
      try {
        const [cliSnap, prodSnap, venSnap] = await Promise.all([
          db.collection('sap_clients').get(),
          db.collection('sap_products').get(),
          db.collection('sap_vendors').get(),
        ]);
        cliSnap.forEach(
          /** @param {any} d */ (d) => {
            const data = d.data() || {};
            const nameNorm = String(data.clientName || d.id)
              .toUpperCase()
              .normalize('NFD')
              .replace(/[̀-ͯ]/g, '')
              .replace(/\s+/g, ' ')
              .trim();
            if (nameNorm && data.cardCode) sapClients.set(nameNorm, String(data.cardCode));
          }
        );
        prodSnap.forEach(
          /** @param {any} d */ (d) => {
            const data = d.data() || {};
            if (data.appCode && data.sapItemCode)
              sapProducts.set(String(data.appCode), String(data.sapItemCode));
          }
        );
        venSnap.forEach(
          /** @param {any} d */ (d) => {
            const data = d.data() || {};
            const vendorKey = String(data.vendorKey || d.id)
              .toUpperCase()
              .normalize('NFD')
              .replace(/[̀-ͯ]/g, '')
              .replace(/\s+/g, ' ')
              .trim();
            const slp = Number(data.slpCode);
            if (vendorKey && Number.isFinite(slp)) sapVendors.set(vendorKey, slp);
          }
        );
      } catch (mapErr) {
        console.warn('onPedidoConfirmedSendToSap: mapping load failed (non-blocking)', {
          err: mapErr?.message || String(mapErr),
        });
      }

      // E3 reparto-dep12 §1: el core filtra lineas enTransito del payload SAP
      // cuando el flag está ON (migra al físico via scanDep12ToDep11Transitions
      // y el trigger se dispara de nuevo). Fail-open si el doc no existe.
      let dep12EnabledForSap = false;
      try {
        const flagsDoc = await loadFeatureFlagsDoc({ fbDb: db });
        dep12EnabledForSap = isDep12RepartoEnabled(flagsDoc);
      } catch {
        dep12EnabledForSap = false;
      }

      const result = await handleAutoSendSap(pedidoId, beforeData, afterData, {
        fbDb: db,
        FieldValue,
        sapClients,
        sapProducts,
        loadSapItemCodes: async () => {
          const [snap] = await db.getAll(db.doc('app_config/stock_snapshot'), {
            fieldMask: ['stock'],
          });
          return codigosConMinusculas((snap.data() || {}).stock);
        },
        sapVendors,
        // v1004 (2026-09-22): DocSeries "APP" del config; buildQuotationPayload
        // lo pasa como payload.Series. Sin esto, SAP aplica default del user SL
        // y clasifica los SQ contra la BU equivocada (bug cross-BU 2026-09-22).
        appSeriesId,
        // E3 reparto-dep12 §1: skip líneas enTransito del payload.
        dep12Enabled: dep12EnabledForSap,
        // v991 (SecAudit run-1 HIGH #5): fresh lookup del vendor real del owner
        // desde roles/{uid}.vendor. handleAutoSendSap lo pasa a
        // buildQuotationPayload para resolver SlpCode (en vez de confiar en
        // pedido.ownerVendor, que un VDE hostil puede spoofear via devtools).
        getUserVendor: async (uid) => {
          const snap = await db.doc(`roles/${uid}`).get();
          return (snap.data() || {}).vendor || null;
        },
        sl: {
          fetch: globalThis.fetch,
          sapConfig,
          log: (msg, extra) => console.log(msg, extra || {}),
        },
      });

      // Log estructurado del resultado.
      if (result.result === AUTO_SEND_RESULT.SENT_OK) {
        console.log('onPedidoConfirmedSendToSap OK', {
          pedidoId,
          docNum: result.docNum,
          docEntry: result.docEntry,
          cliente: afterData.clientName,
        });
      } else if (
        result.result === AUTO_SEND_RESULT.SKIP_ALREADY_SENT ||
        result.result === AUTO_SEND_RESULT.SKIP_ALL_BO ||
        result.result === AUTO_SEND_RESULT.SKIP_NO_LINES ||
        result.result === AUTO_SEND_RESULT.SKIP_NO_CARDCODE ||
        result.result === AUTO_SEND_RESULT.SKIP_LOCKED ||
        result.result === AUTO_SEND_RESULT.SKIP_DISCOUNT_REJECTED ||
        result.result === AUTO_SEND_RESULT.SKIP_STAGE
      ) {
        // Skips normales — log info para debugging pero no error.
        console.log('onPedidoConfirmedSendToSap skip', {
          pedidoId,
          result: result.result,
          reason: result.reason,
        });
      } else if (result.result === AUTO_SEND_RESULT.ERROR_RACE) {
        // Otra sesion (client-side auto-send) gano la carrera. No es error real.
        console.log('onPedidoConfirmedSendToSap race lost', {
          pedidoId,
          winnerDocNum: result.docNum,
        });
      } else {
        // ERROR_SL — algo fallo. Log error para monitoring/Sentry.
        console.error('onPedidoConfirmedSendToSap ERROR', {
          pedidoId,
          error: result.error,
          cliente: afterData.clientName,
        });
      }
    } catch (e) {
      console.error('onPedidoConfirmedSendToSap uncaught exception', {
        pedidoId,
        error: e?.message || String(e),
        stack: e?.stack?.split('\n').slice(0, 3).join('\n'),
      });
    }
  }
);

// v1279 (2026-10-14): onStockChangeFIFOAssign ELIMINADO.
// Historia: v1277 Fase 1 dual mode → v1278 Fase 2 early return → v1279
// Fase 3 cleanup. El reparto es 100% manual via onDep11IncreaseCreateReparto
// + modal "Reparto" de Pablo. Al deployar este cambio, Firebase borra la CF
// del backend. Para re-habilitar en el futuro: ver git log antes de este commit.

/**
 * v1277 (2026-10-14): onDep11IncreaseCreateReparto — reparto manual Fase 1.
 *
 * Mismo trigger que onStockChangeFIFOAssign (on-write app_config/stock_snapshot),
 * CORRE EN PARALELO para dual mode. Mientras:
 *   - El FIFO viejo sigue promoviendo BO → ASIG automatico (safety net).
 *   - Este CF nuevo crea docs en `ingresos_reparto/` por cada SKU con delta
 *     positivo en dep 11 + clientes BO. Pablo los procesa manualmente desde
 *     el modal "Reparto" (que llega en Fase 2 / v1278).
 *
 * Fase 2 shippea el modal UI + migracion ASIG→BO + deshabilita este viejo
 * trigger (ya migrado todo al reparto manual).
 *
 * Observabilidad Fase 1: logs separados ("onDep11IncreaseCreateReparto done")
 * para debuggear sin confundir con el FIFO viejo.
 */
export const onDep11IncreaseCreateReparto = onDocumentWritten(
  {
    region: REGION,
    document: 'app_config/stock_snapshot',
    retry: false,
    memory: '512MiB',
    timeoutSeconds: 300,
  },
  async (event) => {
    const before = event.data?.before?.data() ?? null;
    const after = event.data?.after?.data() ?? null;
    if (!after) return;
    const db = getFirestore();
    const deps = {
      fbDb: db,
      /** @param {string} msg @param {Record<string, unknown>} [extra] */
      log: (msg, extra) => console.log(msg, extra || {}),
      // Los pasos de abajo miran los mismos pedidos: se leen una sola vez.
      pedidosAbiertos: unaSolaLectura(db),
    };
    const r = await createIngresosRepartoFromDelta(deps, before, after);
    // v1384 (2026-10-21): segunda pasada — reconciliación retrospectiva.
    // Crea repartos para SKUs con fisico>0 + BO vigente>0 + sin reparto abierto
    // que nunca disparó el delta (porque el fisico estaba estable tapado por
    // otras reservas). Ejemplo CUDC201HG: fisico 7 estable, 10 clientes en BO
    // pero nunca se creó reparto porque dep11 nunca subió.
    const r2 = await reconcileRepartosFaltantes(deps, after);
    // P0 stock: el reconciliador queda en observación. Un snapshot incompleto
    // jamás autoriza una baja; aplicar un lote exige una aprobación separada y
    // una revalidación transaccional del pedido/saldo justo antes de escribir.
    const r3 = await revertSobreAsignadas(deps, after, { dryRun: true });
    // E2 reparto-dep12: 2 scanners nuevos detrás del feature flag
    // `dep12_reparto_enabled`. Si el flag está OFF (default), skip — garantiza
    // que el deploy de E2 no cambie behavior hasta activación consciente.
    const flagsDoc = await loadFeatureFlagsDoc(deps);
    const dep12Enabled = isDep12RepartoEnabled(flagsDoc);
    /** @type {{revertidas: any[], skipped: any[], errors: string[]}} */
    let r4 = { revertidas: [], skipped: [], errors: [] };
    /** @type {{migradas: any[], skipped: any[], errors: string[]}} */
    let r5 = { migradas: [], skipped: [], errors: [] };
    if (dep12Enabled) {
      r4 = await scanCancelledTransito(deps, before, after);
      // Ese paso modificó pedidos: el siguiente necesita leerlos de nuevo.
      if (r4.revertidas.length) deps.pedidosAbiertos = unaSolaLectura(db);
      r5 = await scanDep12ToDep11Transitions(deps, after);
    }
    console.log('onDep11IncreaseCreateReparto done', {
      deltaCreated: r.created.length,
      deltaSkipped: r.skipped.length,
      deltaErrors: r.errors.length,
      reconcileCreated: r2.created.length,
      reconcileSkipped: r2.skipped.length,
      reconcileErrors: r2.errors.length,
      // v1519 §64.3: auto-close de ingresos con `clientesBO` stale (SKU
      // con reparto activo pero sin BO vigente). Precedente SATO 2026-10-23.
      reconcileAutoCerrados: (r2.autoCerrados && r2.autoCerrados.length) || 0,
      sobreAsignadasRevertidas: r3.revertidas.length,
      sobreAsignadasErrors: r3.errors.length,
      // v1522: pedidos que cambiaron durante el cálculo (ej. reparto de Pablo
      // en el medio) — no se escriben en esta vuelta para no pisarlos.
      sobreAsignadasSkipped: (r3.skipped && r3.skipped.length) || 0,
      // E2 reparto-dep12.
      dep12Enabled,
      transitoCanceladasRevertidas: r4.revertidas.length,
      transitoCanceladasErrors: r4.errors.length,
      transitoCruzadas: r5.migradas.length,
      transitoCruzadasErrors: r5.errors.length,
    });
  }
);

// Nombre viejo: antes re-exportaba el handler de arriba. Firebase despliega una
// función por cada export, así que cada cambio de stock corría DOS veces en
// paralelo y creaba ingresos repetidos. Queda sin efecto; se puede borrar en
// Firebase y quitar de acá cuando ya no exista en producción.
export const onStockSnapshotWrittenReparto = onDocumentWritten(
  {
    region: REGION,
    document: 'app_config/stock_snapshot',
    retry: false,
    memory: '256MiB',
    timeoutSeconds: 10,
  },
  async () => {}
);

/**
 * E3 reparto-dep12 §3: safety-net scheduled.
 *
 * Corre cada 60 min como red de seguridad por si el trigger
 * `onDep11IncreaseCreateReparto` perdió un event (ej. race de deploy, event
 * duplicado colapsado, CF reinicio). Lee el snapshot actual + invoca
 * `scanCancelledTransito` + `scanDep12ToDep11Transitions` contra el snapshot
 * (sin before — los 2 scanners son idempotentes).
 *
 * Detrás del feature flag `dep12_reparto_enabled`. OFF por default = no-op.
 */
export const scheduledTransitoSafetyNet = onSchedule(
  {
    region: REGION,
    schedule: 'every 60 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 0,
    memory: '256MiB',
    timeoutSeconds: 300,
  },
  async () => {
    const db = getFirestore();
    const deps = {
      fbDb: db,
      /** @param {string} msg @param {Record<string, unknown>} [extra] */
      log: (msg, extra) => console.log(msg, extra || {}),
    };
    const flagsDoc = await loadFeatureFlagsDoc(deps);
    const dep12Enabled = isDep12RepartoEnabled(flagsDoc);
    if (!dep12Enabled) {
      console.log('scheduledTransitoSafetyNet skip', { dep12Enabled });
      return;
    }
    const snapDoc = await db.doc('app_config/stock_snapshot').get();
    if (!snapDoc.exists) {
      console.log('scheduledTransitoSafetyNet skip', { reason: 'no_snapshot' });
      return;
    }
    const after = snapDoc.data() || null;
    if (!after) {
      console.log('scheduledTransitoSafetyNet skip', { reason: 'empty_snapshot' });
      return;
    }
    // `before=null` fuerza a los scanners a comparar contra "sin stock previo".
    // Ambos son idempotentes (§104 derivada 2: re-check dentro del tx).
    const r4 = await scanCancelledTransito(deps, null, after);
    const r5 = await scanDep12ToDep11Transitions(deps, after);
    console.log('scheduledTransitoSafetyNet done', {
      transitoCanceladasRevertidas: r4.revertidas.length,
      transitoCanceladasErrors: r4.errors.length,
      transitoCruzadas: r5.migradas.length,
      transitoCruzadasErrors: r5.errors.length,
    });
    // Log operativo para auditoría (§64.2 patrón — fire-and-forget).
    try {
      await db.collection('operations_log').add({
        type: 'transito_safety_net_run',
        transitoCanceladasRevertidas: r4.revertidas.length,
        transitoCanceladasErrors: r4.errors.length,
        transitoCruzadas: r5.migradas.length,
        transitoCruzadasErrors: r5.errors.length,
        timestamp: new Date(),
      });
    } catch (_e) {
      /* non-fatal */
    }
  }
);

/**
 * v1277: applyRepartoManualCF — callable HTTPS para que Pablo/admin aplique
 * un reparto manual desde el modal "Reparto".
 *
 * Input:
 *   {
 *     ingresoId: 'docId_de_ingresos_reparto',
 *     assignments: [{pedidoId, lineIndex, qtyAsignada}, ...]
 *   }
 *
 * Output: {ok, applied, errors}
 *
 * Gate (Fase 1): admin/gerente (role check). Fase 2 agregara chequeo email
 * de Pablo cuando se consolide la lista whitelist.
 *
 * Auth: validado via auth.token del callable (misma convencion que
 * updateAsigLineStateCF). enforceAppCheck=false por consistency con el
 * resto de callables (ver reference_appcheck).
 */
export const applyRepartoManualCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    memory: '256MiB',
    timeoutSeconds: 60,
  },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    const email = String(auth.token?.email || '').toLowerCase();
    const domain = email.split('@')[1] || '';
    if (domain !== 'shimano.com.ar' && domain !== 'shimano.uy') {
      throw new HttpsError('permission-denied', 'dominio no permitido');
    }
    const db = getFirestore();
    // Role gate: admin/gerente OR pablo.gonzalez@shimano.com.ar puede aplicar.
    // v1278 (2026-10-14): Mariano agrego el email de Pablo al whitelist.
    const PABLO_EMAIL = 'pablo.gonzalez@shimano.com.ar';
    try {
      // v1342 (2026-10-15) FIX: antes leia `users/{uid}` pero la coleccion fuente
      // de verdad es `roles/{uid}` (firestore.rules linea 23). Admin/gerente sin
      // doc en `users/*` recibia 'permission-denied' por error.
      const roleDoc = await db.collection('roles').doc(auth.uid).get();
      const role = String((roleDoc.data() || {}).role || '').toLowerCase();
      const isAllowed = role === 'admin' || role === 'gerente' || email === PABLO_EMAIL;
      if (!isAllowed) {
        throw new HttpsError(
          'permission-denied',
          'solo admin, gerente o Pablo puede aplicar reparto'
        );
      }
    } catch (e) {
      // SEC-M5 (HARDENING5 B2, 2026-11-19): rol lookup via Firestore puede
      // fallar con error que incluye path `/roles/<uid>`. Log full al servidor;
      // mensaje generico ES al cliente.
      if (e instanceof HttpsError) throw e;
      console.error('[applyRepartoManualCF:roleLookup]', e);
      throw new HttpsError('internal', 'no se pudo validar rol');
    }
    const data = req.data || {};
    const assignments = Array.isArray(data.assignments) ? data.assignments : [];
    // v1312: eliminations[] opcional ({pedidoId, lineIndex, qtyEliminar}).
    const eliminations = Array.isArray(data.eliminations) ? data.eliminations : [];
    // v1519 hotfix (2026-10-28): allowSobrante=true habilita "Cerrar reparto"
    // con assignments+eliminations vacios (flow §40). Antes el guard rechazaba
    // sin consultar allowSobrante y el core tampoco lo recibia → Pablo veia
    // "assignments y eliminations vacios" al apretar "Cerrar reparto".
    const allowSobrante = data.allowSobrante === true;

    // v1649 (2026-12-13): branch virtual — cliente mandó `{virtual:true, sku,
    // clientesBO, assignments, eliminations}` desde una card virtual (SKU con
    // BO vigente sin ingreso físico registrado). Crear doc on-demand +
    // delegar al core con el ingresoId recién creado.
    let ingresoId = String(data.ingresoId || '').trim();
    /** @type {string|null} */
    let createdVirtualDocId = null;
    if (data.virtual === true) {
      const vSku = String(data.sku || '')
        .toUpperCase()
        .trim();
      const vClientesBO = Array.isArray(data.clientesBO) ? data.clientesBO : [];
      if (!vSku) throw new HttpsError('invalid-argument', 'sku requerido para virtual');
      if (vClientesBO.length === 0) {
        throw new HttpsError('invalid-argument', 'clientesBO requerido para virtual');
      }
      if (assignments.length === 0 && eliminations.length === 0) {
        throw new HttpsError('invalid-argument', 'assignments y eliminations vacios');
      }
      // Anti-race: si otro flow (pipeline onDep11IncreaseCreateReparto o
      // reconcileRepartosFaltantes) creó un doc activo en el medio, abortar
      // y pedir al usuario refrescar. Prefiero rechazar antes que generar
      // 2 docs del mismo SKU (bug "FXS70MHC2 x2 cards" precedente 2026-10-28).
      try {
        const existingQ = await db
          .collection('ingresos_reparto')
          .where('sku', '==', vSku)
          .where('status', 'in', ['pending', 'in_progress'])
          .get();
        // Un ingreso de tránsito (dep 12) no impide repartir el depósito.
        if (existingQ.docs.some((/** @type {any} */ d) => !esIngresoTransito(d.data()))) {
          throw new HttpsError(
            'aborted',
            'ya existe un ingreso activo para el SKU ' +
              vSku +
              '. Refrescá el modal Reparto y aplicá sobre el card real.'
          );
        }
      } catch (raceErr) {
        if (raceErr instanceof HttpsError) throw raceErr;
        console.error('[applyRepartoManualCF:virtual:race]', raceErr);
        throw new HttpsError('internal', 'no se pudo validar unicidad del SKU');
      }
      const nowIso = new Date().toISOString();
      const sumQty = assignments.reduce(
        (/** @type {number} */ s, /** @type {any} */ a) => s + (Number(a && a.qtyAsignada) || 0),
        0
      );
      const qtyBackorderTotal = vClientesBO.reduce(
        (/** @type {number} */ s, /** @type {any} */ c) => s + (Number(c && c.qtyBackorder) || 0),
        0
      );
      try {
        const ref = await db.collection('ingresos_reparto').add({
          sku: vSku,
          qtyIngresada: sumQty,
          detectedAt: nowIso,
          status: 'in_progress',
          clientesBO: vClientesBO,
          qtyBackorderTotal,
          clientesCount: vClientesBO.length,
          appliedAt: null,
          appliedBy: null,
          assignments: null,
          // Audit trail — distingue de ingresos reales del pipeline.
          source: 'manual-sin-fisico',
          createdBy: email,
          createdAt: nowIso,
          // dedupeKey único — el pipeline usa {sku}|{afterDep11}; este usa iso.
          dedupeKey: vSku + '|manual-sin-fisico|' + nowIso,
        });
        ingresoId = ref.id;
        createdVirtualDocId = ref.id;
        console.log('[applyRepartoManualCF:virtual] doc creado', {
          sku: vSku,
          id: ref.id,
          qtyIngresada: sumQty,
          clientesCount: vClientesBO.length,
        });
      } catch (createErr) {
        console.error('[applyRepartoManualCF:virtual:create]', createErr);
        throw new HttpsError('internal', 'no se pudo crear el ingreso virtual');
      }
    } else {
      if (!ingresoId) throw new HttpsError('invalid-argument', 'ingresoId requerido');
      if (assignments.length === 0 && eliminations.length === 0 && !allowSobrante) {
        throw new HttpsError('invalid-argument', 'assignments y eliminations vacios');
      }
    }

    try {
      const r = await applyRepartoManualCore(
        { fbDb: db, log: (msg, extra) => console.log(msg, extra || {}) },
        {
          ingresoId,
          assignments: assignments.map((/** @type {any} */ a) => ({
            pedidoId: String(a.pedidoId || ''),
            lineIndex: Number(a.lineIndex) || 0,
            qtyAsignada: Number(a.qtyAsignada) || 0,
          })),
          eliminations: eliminations.map((/** @type {any} */ e) => ({
            pedidoId: String(e.pedidoId || ''),
            lineIndex: Number(e.lineIndex) || 0,
            qtyEliminar: Number(e.qtyEliminar) || 0,
          })),
          appliedByEmail: email,
          allowSobrante,
        }
      );
      // v1649: si creamos el doc virtual y el core no aplicó nada, rollback
      // best-effort. Si tocó algún pedido el doc se conserva como registro.
      if (createdVirtualDocId && debeBorrarIngresoVirtual(r)) {
        try {
          await db.collection('ingresos_reparto').doc(createdVirtualDocId).delete();
          console.log('[applyRepartoManualCF:virtual:rollback]', { id: createdVirtualDocId });
        } catch (rbErr) {
          console.error('[applyRepartoManualCF:virtual:rollback-fail]', rbErr);
        }
      }
      return r;
    } catch (e) {
      // v1649: rollback del doc virtual si el core tiró excepción.
      if (createdVirtualDocId) {
        try {
          await db.collection('ingresos_reparto').doc(createdVirtualDocId).delete();
          console.log('[applyRepartoManualCF:virtual:rollback-throw]', { id: createdVirtualDocId });
        } catch (rbErr) {
          console.error('[applyRepartoManualCF:virtual:rollback-throw-fail]', rbErr);
        }
      }
      // SEC-M5 (HARDENING5 B2, 2026-11-19): el core `reparto-core.js` tira
      // business errors + Firestore tx errors nativos. El `.message` crudo
      // filtra docIds/paths. Log full al servidor; mensaje generico ES al
      // cliente. Business errors (`e._errorCode`) no aplican aca — el core
      // actual no los expone.
      if (e instanceof HttpsError) throw e;
      console.error('[applyRepartoManualCF:general]', e);
      throw new HttpsError('internal', 'reparto fallo, reintenta en unos segundos');
    }
  }
);

/**
 * §63 (2026-10-23) v1442 — releaseAsigCF
 *
 * Endpoint único cross-vendor para los 2 flows que §61 destrabó con rule
 * abierta a `pedidos.update` para VDE (sin check de ownerUid). Cierra el
 * parche: la mutación cross-vendor pasa SIEMPRE por este CF con validación
 * server-side (admin/gerente/interno OR ownerUid/assignedVendorUid del
 * waitlist, patrón §44/§46/§59).
 *
 * Actions:
 *   remove_item  — §40.7 "Quitar producto" (X en modal waitlist-card).
 *   rechazo_cpst — §40.6 "cliente_rechazo_cpst" (modal delete-choice).
 *
 * Payload:
 *   { action: 'remove_item'|'rechazo_cpst', waitlistId: string, itemIndex?: number }
 *
 * Response:
 *   { ok: true, unitsCancelled, linesCancelled, pedidosMutated, waitlistDeleted }
 *
 * Rechazos de negocio sin escrituras (details.errorCode): CLIENT_DATA_MISSING
 * (falta el cardCode de la orden o del pedido de origen) y
 * RELEASE_CROSS_CLIENT (la reserva es de otro cliente), además de los de rol.
 */
export const releaseAsigCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    memory: '256MiB',
    timeoutSeconds: 60,
  },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    const email = String(auth.token?.email || '').toLowerCase();
    const domain = email.split('@')[1] || '';
    if (domain !== 'shimano.com.ar' && domain !== 'shimano.uy') {
      throw new HttpsError('permission-denied', 'dominio no permitido');
    }
    const data = req.data || {};
    try {
      const r = await releaseAsigCore(
        {
          fbDb: getFirestore(),
          log: (/** @type {string} */ m, /** @type {any} */ extra) => console.log(m, extra || {}),
          now: () => Date.now(),
        },
        {
          auth,
          action: String(data.action || ''),
          waitlistId: String(data.waitlistId || ''),
          itemIndex: typeof data.itemIndex === 'number' ? data.itemIndex : undefined,
          // PR G v1579 §Decisión-5: flag del cliente tras confirm().
          confirmedLastItemRemoval: !!data.confirmedLastItemRemoval,
        }
      );
      return r;
    } catch (e) {
      // SEC-M5 (HARDENING5 B2, 2026-11-19): el core puede tirar business
      // errors (`e._errorCode` + message pre-sanitizado por mkErr) o
      // Firestore tx errors nativos. BUSINESS re-throw preservado;
      // INFRASTRUCTURE log full + mensaje generico ES.
      if (e instanceof HttpsError) throw e;
      if (e && e._errorCode) {
        // El core adjunta `_errorDetails.errorCode` cuando rechaza por rol o
        // permiso, para que el cliente muestre el mensaje correspondiente.
        const details =
          e._errorDetails && typeof e._errorDetails === 'object' ? e._errorDetails : undefined;
        throw new HttpsError(e._errorCode, e.message || 'release asig fallo', details);
      }
      console.error('[releaseAsigCF:general]', e);
      throw new HttpsError('internal', 'release asig fallo, reintenta en unos segundos');
    }
  }
);

/**
 * S-7 P0-A Fase 2 (2026-11-25) — getUsersDirectoryCF
 *
 * Endpoint callable que devuelve la lista de users sin secretos. Cierra el
 * hueco S04 para las pantallas client-side que antes leían
 * `collection('roles').where('role','==','vendedor').get()` y post #1445
 * recibirían snapshots vacíos (rama vulnerable removida).
 *
 * Consumidores migrados en el mismo PR:
 *   - index.html loadVdiPartnerUsers (rama vendedor)
 *   - index.html ensureVdeUsersLoaded
 *   - src/domains/master-clientes.js (all users)
 *
 * Validaciones:
 *   1. Auth requerida (auth.uid presente).
 *   2. Rol caller ∈ {admin, gerente, interno, vendedor}. Otros → permission-denied.
 *   3. Rate limit 600/hr por uid (defensa en profundidad).
 *   4. Payload saneado por el core (filterRole validado, uids truncado a 50).
 *
 * Nunca retorna passwordHash, passwordSalt, totpSecret, totpEnabled
 * (ver PRIVATE_FIELDS en directory-core.js). El core solo copia los
 * campos de PUBLIC_FIELDS.
 */
export const getUsersDirectoryCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    memory: '256MiB',
    timeoutSeconds: 60,
  },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }

    const db = getFirestore();

    // Validar rol del caller. roles/{uid} queda cerrado a cross-vendor
    // tras #1445; el caller siempre puede leer su propio doc (self-read).
    let callerRole = null;
    try {
      const callerRoleSnap = await db.collection('roles').doc(auth.uid).get();
      callerRole = callerRoleSnap.exists
        ? String((callerRoleSnap.data() || {}).role || '').toLowerCase()
        : null;
    } catch (e) {
      // SEC-M5: path contiene UID; log full al servidor, mensaje genérico ES.
      if (e instanceof HttpsError) throw e;
      console.error('[getUsersDirectoryCF:roleLookup]', e);
      throw new HttpsError('internal', 'no se pudo validar rol');
    }

    if (!['admin', 'gerente', 'interno', 'vendedor'].includes(callerRole || '')) {
      throw new HttpsError('permission-denied', 'rol no autorizado');
    }

    // Rate limit (defensa en profundidad). El preset `getUsersDirectoryCF`
    // da 600 reqs/hr/uid: cubre uso legítimo (Planner refresca varias veces)
    // y corta abuse loops.
    const _rl = await checkAndIncrementRateLimit(
      { fbDb: db, log: (m, extra) => console.log(m, extra || {}) },
      auth.uid,
      'getUsersDirectoryCF',
      RATE_LIMITS.getUsersDirectoryCF.threshold,
      RATE_LIMITS.getUsersDirectoryCF.windowMs
    );
    if (!_rl.allowed) {
      throw new HttpsError(
        'resource-exhausted',
        `Rate limit alcanzado (${_rl.count}/${_rl.threshold}). Reintentá después de ${_rl.resetAt}.`,
        { resetAt: _rl.resetAt, threshold: _rl.threshold }
      );
    }

    try {
      const result = await getUsersDirectoryCore(
        {
          fbDb: db,
          log: (m, extra) => console.log(m, extra || {}),
          now: () => new Date(),
        },
        req.data || {}
      );
      return result;
    } catch (e) {
      if (e instanceof HttpsError) throw e;
      console.error('[getUsersDirectoryCF:general]', e);
      throw new HttpsError('internal', 'error interno; reintentá en unos segundos');
    }
  }
);

/**
 * getTotpStatusCF — devuelve el estado TOTP de un usuario sin exponer el secreto.
 *
 * S04 B2-b (2026-11-25): reemplaza la lectura directa de /roles/{uid}.totpSecret
 * en admin-users.js. El secreto crudo jamas sale del servidor; el cliente recibe
 * solo {enabled, hasSecret, setAt}.
 *
 * Permisos: solo admin o gerente pueden consultar el estado TOTP de otro usuario.
 * Log de auditoria: escribe en operations_log (fire-and-forget).
 */
export const getTotpStatusCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    memory: '256MiB',
    timeoutSeconds: 60,
  },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    const db = getFirestore();
    // Verificar rol del caller: solo admin o gerente pueden consultar estado TOTP.
    let callerRole = null;
    try {
      const snap = await db.collection('roles').doc(auth.uid).get();
      callerRole = snap.exists ? String((snap.data() || {}).role || '').toLowerCase() : null;
    } catch (e) {
      if (e instanceof HttpsError) throw e;
      console.error('[getTotpStatusCF:roleCheck]', e);
      throw new HttpsError('internal', 'no se pudo validar rol');
    }
    if (!['admin', 'gerente'].includes(callerRole || '')) {
      throw new HttpsError('permission-denied', 'rol no autorizado');
    }
    // Validar targetUid.
    const { targetUid } = req.data || {};
    if (!targetUid || typeof targetUid !== 'string' || !targetUid.trim()) {
      throw new HttpsError('invalid-argument', 'targetUid requerido');
    }
    // Leer estado TOTP via core (sin exponer secreto crudo).
    try {
      const result = await getTotpStatusCore(
        { fbDb: db, log: (m, extra) => console.log(m, extra || {}) },
        targetUid
      );
      // Auditoria (fire-and-forget).
      db.collection('operations_log')
        .add({
          type: 'totp_status_queried',
          callerUid: auth.uid,
          targetUid,
          at: new Date().toISOString(),
        })
        .catch(() => {});
      return result;
    } catch (e) {
      if (e instanceof HttpsError) throw e;
      console.error('[getTotpStatusCF:core]', e);
      throw new HttpsError('internal', 'error interno');
    }
  }
);

/**
 * Dashboard de Ventas (2026-10-29) — dashboardVentasCF
 *
 * Wrapper fino (CLAUDE.md §7): la logica vive en core/dashboard-ventas-core.js.
 * Lee BigQuery con parametros tipados; cache en memoria acotada (200 entradas).
 */
const _dashboardVentasCache = createBoundedCache(200);

export const dashboardVentasCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    memory: '512MiB',
    timeoutSeconds: 60,
  },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    const email = String(auth.token?.email || '').toLowerCase();
    const domain = email.split('@')[1] || '';
    // Mismos dominios que commitPedidoCF (PACHI usa gmail.com). El gate real
    // es roles/{uid} dentro del core.
    const ALLOWED_DOMAINS = new Set(['shimano.com.ar', 'shimano.uy', 'gmail.com']);
    if (!ALLOWED_DOMAINS.has(domain)) {
      throw new HttpsError('permission-denied', 'dominio no permitido');
    }
    // SEC-M11 (2026-11-19): rate limiting BQ consistente con rate-limit-core
    // existente (sapProxy, updateAsigLineState, etc.). Preset en RATE_LIMITS.
    const _db = getFirestore();
    const _rl = await checkAndIncrementRateLimit(
      { fbDb: _db, log: (m, extra) => console.log(m, extra || {}) },
      auth.uid,
      'dashboardVentasCF',
      RATE_LIMITS.dashboardVentasCF.threshold,
      RATE_LIMITS.dashboardVentasCF.windowMs
    );
    if (!_rl.allowed) {
      throw new HttpsError(
        'resource-exhausted',
        `Rate limit alcanzado (${_rl.count}/${_rl.threshold}). Reintentá después de ${_rl.resetAt}.`,
        { resetAt: _rl.resetAt, threshold: _rl.threshold }
      );
    }
    try {
      const db = _db;
      /** @type {any} */
      let bq = null;
      return await dashboardVentasCore(
        {
          runQuery: async (/** @type {any} */ q) => {
            if (!bq) {
              const { BigQuery } = await import('@google-cloud/bigquery');
              bq = new BigQuery({ projectId: 'app-vendedores-shimano' });
            }
            const [rows] = await bq.query({
              query: q.query,
              params: q.params,
              types: q.types,
              location: 'southamerica-east1',
            });
            return rows;
          },
          getUserRole: async (/** @type {string} */ uid) => {
            const snap = await db.collection('roles').doc(uid).get();
            const d = snap.exists ? snap.data() || {} : {};
            return { role: d.role, vendor: d.vendor };
          },
          getConfig: async () => {
            try {
              const snap = await db.collection('app_config').doc('dashboard_ventas').get();
              const d = snap.exists ? snap.data() || {} : {};
              return { mostrarEstimados: d.mostrarEstimados === true };
            } catch (_e) {
              return { mostrarEstimados: false };
            }
          },
          cache: _dashboardVentasCache,
          now: () => Date.now(),
          log: (/** @type {string} */ m, /** @type {any} */ extra) => console.log(m, extra || {}),
        },
        { auth, data: req.data || {} }
      );
    } catch (e) {
      if (e instanceof HttpsError) throw e;
      const code = e && /** @type {any} */ (e).code;
      if (
        code === 'unauthenticated' ||
        code === 'permission-denied' ||
        code === 'invalid-argument'
      ) {
        throw new HttpsError(code, e.message || 'dashboard ventas rechazado');
      }
      console.error('dashboardVentasCF unexpected error', e);
      throw new HttpsError('internal', 'dashboard ventas fallo');
    }
  }
);

/**
 * v1540 (2026-11-02, APP-06) — pedidosDelMesCF
 *
 * Facturación efectivamente emitida por cliente y SKU de un mes (BigQuery
 * v_ventas_lineas). Wrapper fino (CLAUDE.md §7): la lógica y el alcance por
 * rol viven en core/pedidos-del-mes-core.js. El vendedor ve solo sus clientes
 * (roles/{uid}.vendor, leído acá en el servidor); admin/gerente, todo el país;
 * v1552: el interno (VDI) ve su zona + la de sus parejas VDE.
 */
const _pedidosDelMesCache = createBoundedCache(200);

export const pedidosDelMesCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    memory: '512MiB',
    timeoutSeconds: 60,
  },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    const email = String(auth.token?.email || '').toLowerCase();
    const domain = email.split('@')[1] || '';
    // Mismos dominios que dashboardVentasCF (PACHI usa gmail.com). El gate
    // real es roles/{uid} dentro del core.
    const ALLOWED_DOMAINS = new Set(['shimano.com.ar', 'shimano.uy', 'gmail.com']);
    if (!ALLOWED_DOMAINS.has(domain)) {
      throw new HttpsError('permission-denied', 'dominio no permitido');
    }
    // SEC-M11 (2026-11-19): rate limiting BQ — ver dashboardVentasCF.
    const _db = getFirestore();
    const _rl = await checkAndIncrementRateLimit(
      { fbDb: _db, log: (m, extra) => console.log(m, extra || {}) },
      auth.uid,
      'pedidosDelMesCF',
      RATE_LIMITS.pedidosDelMesCF.threshold,
      RATE_LIMITS.pedidosDelMesCF.windowMs
    );
    if (!_rl.allowed) {
      throw new HttpsError(
        'resource-exhausted',
        `Rate limit alcanzado (${_rl.count}/${_rl.threshold}). Reintentá después de ${_rl.resetAt}.`,
        { resetAt: _rl.resetAt, threshold: _rl.threshold }
      );
    }
    try {
      const db = _db;
      /** @type {any} */
      let bq = null;
      return await pedidosDelMesCore(
        {
          runQuery: async (/** @type {any} */ q) => {
            if (!bq) {
              const { BigQuery } = await import('@google-cloud/bigquery');
              bq = new BigQuery({ projectId: 'app-vendedores-shimano' });
            }
            const [rows] = await bq.query({
              query: q.query,
              params: q.params,
              types: q.types,
              location: 'southamerica-east1',
            });
            return rows;
          },
          getUserRole: async (/** @type {string} */ uid) => {
            const snap = await db.collection('roles').doc(uid).get();
            const d = snap.exists ? snap.data() || {} : {};
            /** @type {string[]} */
            const partnerVendors = [];
            // v1552: interno → vendedores pareja (VDE con internalPartnerUid = uid).
            if (String(d.role || '').toLowerCase() === 'interno') {
              const ps = await db.collection('roles').where('internalPartnerUid', '==', uid).get();
              ps.forEach((/** @type {any} */ doc) => {
                const v = (doc.data() || {}).vendor;
                if (v) partnerVendors.push(String(v));
              });
            }
            return { role: d.role, vendor: d.vendor, partnerVendors };
          },
          cache: _pedidosDelMesCache,
          now: () => Date.now(),
          log: (/** @type {string} */ m, /** @type {any} */ extra) => console.log(m, extra || {}),
        },
        { auth, data: req.data || {} }
      );
    } catch (e) {
      if (e instanceof HttpsError) throw e;
      const code = e && /** @type {any} */ (e).code;
      if (
        code === 'unauthenticated' ||
        code === 'permission-denied' ||
        code === 'invalid-argument'
      ) {
        throw new HttpsError(code, e.message || 'pedidos del mes rechazado');
      }
      console.error('pedidosDelMesCF unexpected error', e);
      throw new HttpsError('internal', 'pedidos del mes fallo');
    }
  }
);

/**
 * v1278 (2026-10-14): migrateAsigToBOCF — callable one-shot ejecutada por
 * Mariano/admin durante el switchover del motor FIFO al reparto manual.
 *
 * Que hace:
 *   1. Revierte TODAS las lineas state='ASIG' + qtyOpen>0 a state='BO'.
 *      Marca revertedFromAsigAt + revertedFromAsigReason='migration-v1278'.
 *   2. Para cada SKU con dep11 > 0 + clientes BO post-revert, crea doc en
 *      ingresos_reparto/ con source='migration-v1278' para que Pablo reparta.
 *   3. Audit log en asig_migration_log_v1278/{iso}.
 *
 * Idempotente: segunda corrida tendria 0 ASIG revertibles + dedupe skippea
 * la creacion de ingresos.
 *
 * Gate: admin only (operacion sensible, no debe ejecutarla Pablo).
 */
/**
 * §63 Fase 3 Capa 2 (2026-10-23 v1445) — fetchStockLiveCF
 *
 * Callable que consulta al SL el físico dep 11 EN VIVO para una lista de SKUs.
 * Usada por el modal "Pedido en espera" y por commitPedidoCF.
 *
 * GATED por flag `app_config/live_sl.enabled` (default false). Al leer el flag,
 * si false → responde `{ok: true, snapshotFallback: true, reason: 'sl_disabled'}`
 * y el caller cae al snapshot. Apagado del flag es instantáneo (edit en Firestore,
 * sin redeploy).
 *
 * Payload:
 *   { skus: string[], libreSnapshot?: {sku: number}, qtyPedida?: {sku: number} }
 *
 * Response:
 *   { ok, fisicoDep11, snapshotFallback, partial, skusLive[], skusSnapshot[],
 *     reason, durationMs, slRequests }
 *
 * Timeout total: 3 segundos por pedido. Batches de 50 SKUs en paralelo
 * (medición 2026-10-23 §4: P95 ~1s por batch).
 */
export const fetchStockLiveCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    memory: '256MiB',
    timeoutSeconds: 10,
    secrets: [SAP_SL_PASSWORD],
  },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    // SEC F1A-H9 (2026-11-24): rol aprobado leido server-side en vez de
    // dominio. Se mantiene la excepcion PACHI por UID de v1496 §95
    // (PACHI_UIDS pasan aunque su doc de rol no tenga un rol aprobado,
    // salvo que esten deshabilitados o falle la lectura de roles).
    const email = String(auth.token?.email || '').toLowerCase();
    await _requireApprovedRole(getFirestore(), auth, 'fetch_stock_live', {
      extraAllowedUids: PACHI_UIDS,
    });
    const data = req.data || {};
    const skus = Array.isArray(data.skus)
      ? data.skus.map((/** @type {any} */ s) => String(s || '').trim()).filter(Boolean)
      : [];
    if (skus.length === 0) {
      return {
        ok: true,
        fisicoDep11: {},
        snapshotFallback: false,
        partial: false,
        skusLive: [],
        skusSnapshot: [],
        reason: 'ok',
        durationMs: 0,
        slRequests: 0,
      };
    }
    const db = getFirestore();
    // Flag gating: lee app_config/live_sl.enabled.
    try {
      const flagSnap = await db.doc('app_config/live_sl').get();
      const flagData = flagSnap.exists ? flagSnap.data() || {} : {};
      if (!flagData.enabled) {
        return {
          ok: true,
          fisicoDep11: {},
          snapshotFallback: true,
          partial: false,
          skusLive: [],
          skusSnapshot: skus,
          reason: 'sl_disabled',
          durationMs: 0,
          slRequests: 0,
        };
      }
    } catch (_eFlag) {
      // Si no se puede leer el flag, asumimos OFF para no romper.
      return {
        ok: true,
        fisicoDep11: {},
        snapshotFallback: true,
        partial: false,
        skusLive: [],
        skusSnapshot: skus,
        reason: 'sl_disabled',
        durationMs: 0,
        slRequests: 0,
      };
    }
    const sapCfgSnap = await db.doc('app_config/sap_integration').get();
    const sapCfg = sapCfgSnap.data() || {};
    const sl = sapCfg.serviceLayer || {};
    if (!sl.enabled || !sl.url || !sl.companyDB) {
      return {
        ok: true,
        fisicoDep11: {},
        snapshotFallback: true,
        partial: false,
        skusLive: [],
        skusSnapshot: skus,
        reason: 'sl_not_configured',
        durationMs: 0,
        slRequests: 0,
      };
    }
    const sapConfig = {
      url: sl.url,
      companyDB: sl.companyDB,
      userName: sl.username || sl.userName,
      password: SAP_SL_PASSWORD.value(),
      fetch: globalThis.fetch,
    };
    const result = await fetchStockLiveCore(
      {
        sapConfig,
        fbDb: db,
        acquireSlCookie: async () => {
          const sess = await acquireSession(sapConfig);
          // Guardamos ref para release en el callback.
          /** @type {any} */ (globalThis).__lastSlSession = sess;
          return sess.cookie;
        },
        releaseSlCookie: (_cookie, ok) => {
          const sess = /** @type {any} */ (globalThis).__lastSlSession;
          if (sess) releaseSession(sess, ok);
        },
        log: (msg, extra) => console.log(msg, extra || {}),
        now: () => Date.now(),
      },
      {
        skus,
        libreSnapshot: data.libreSnapshot || undefined,
        qtyPedida: data.qtyPedida || undefined,
        timeoutMs: typeof data.timeoutMs === 'number' ? data.timeoutMs : undefined,
      }
    );
    // SEC-H4 (HARDENING5 BATCH 1, 2026-11-19): traducir cap excedido a invalid-argument.
    // El core devuelve { ok:false, errorCode:'TOO_MANY_SKUS' } sin invocar al SL;
    // acá lo exponemos al cliente como error explícito en vez de un snapshotFallback
    // silencioso (mejor señal + previene retries ciegos con el mismo payload).
    if (result && result.ok === false && result.errorCode === 'TOO_MANY_SKUS') {
      // SEC-H4 iter2 (HARDENING5 BATCH 1, 2026-11-19): logging AWAIT antes del throw.
      // §64.2 CLAUDE.md: "TODO rechazo de la CF debe pasar por logging centralizado
      // AWAIT, no fire-and-forget". El bloque de logging previo venía DESPUÉS del
      // throw y nunca se ejecutaba. Mismo shape que logCommitRejection (type,
      // errorCode, userId, userEmail, timestamp) + contexto específico de la CF.
      try {
        await db.collection('operations_log').add({
          type: 'cf_rejected',
          errorCode: 'TOO_MANY_SKUS',
          cf: 'fetchStockLiveCF',
          userId: auth && auth.uid ? auth.uid : null,
          userEmail: email || null,
          requested: Array.isArray(skus) ? skus.length : 0,
          cap: 250,
          reason: result.reason || 'cap_exceeded',
          timestamp: new Date(),
        });
      } catch (_logErr) {
        // fail-safe: no bloquear el throw por falla de log.
        console.warn('operations_log write failed (fetchStockLiveCF TOO_MANY_SKUS)', _logErr);
      }
      throw new HttpsError('invalid-argument', result.error || 'demasiados SKUs por request', {
        errorCode: 'TOO_MANY_SKUS',
        requested: skus.length,
      });
    }
    // operations_log entry fire-and-forget para auditar performance real.
    try {
      const logEntry = {
        type: result.snapshotFallback
          ? 'stock_live_fallback'
          : result.partial
            ? 'stock_live_partial'
            : 'stock_live_fetched',
        skus: skus.length,
        skusLive: result.skusLive.length,
        skusSnapshot: result.skusSnapshot.length,
        durationMs: result.durationMs,
        slRequests: result.slRequests,
        reason: result.reason,
        error: result.error || null,
        userId: auth.uid,
        userEmail: email,
        timestamp: new Date(),
      };
      const addResult = db.collection('operations_log').add(logEntry);
      if (addResult && typeof addResult.catch === 'function') {
        addResult.catch(() => {});
      }
    } catch (_e) {
      // best-effort
    }
    return result;
  }
);

// v1342 (2026-10-15): migrateAsigToBOCF DESACTIVADA.
// Historia: v1278 (2026-10-14) creo esta CF one-shot para hacer switchover
// del FIFO automatico al reparto manual. Ejecucion unica el 2026-10-14 16:30
// UTC revirtio 446 lineas ASIG -> BO + creo 119 ingresos_reparto. OK, era
// el proposito.
// Problema: la CF seguia activa y podia re-ejecutarse por error, revirtiendo
// ASIG nuevas (incluidas las de Pablo). Mariano confirmo que no hace falta
// re-correr. La blockeamos con un throw duro.
// Rollback: si alguna vez hace falta, re-habilitar con guard idempotente
// (chequear doc migrations/v1278-executed antes de correr).
export const migrateAsigToBOCF = onCall(
  { region: REGION, cors: true, enforceAppCheck: false, memory: '128MiB', timeoutSeconds: 10 },
  async () => {
    throw new HttpsError(
      'failed-precondition',
      'migrateAsigToBOCF esta DESACTIVADA (v1342). Es one-shot ejecutada el 2026-10-14. ' +
        'Re-habilitacion requiere code change con guard idempotente — ver functions/index.js:1017.'
    );
  }
);

/**
 * updateAsigLineState — callable HTTPS (E4B step 2 del plan BO/ASIG).
 * Cliente lo invoca con firebase.functions().httpsCallable('updateAsigLineState')
 * ({sourcePedidoId, sourceLineIndex, qty, action, targetPedidoId?}).
 *
 * Muta una linea state='ASIG' de un pedido-app a 'recycled' (cliente lo quiere
 * en pedido nuevo) o 'cancelled' (cliente lo libera). Transaccional.
 *
 * Auth: caller debe estar autenticado como @shimano.com.ar o @shimano.uy
 * (validacion dentro del core). Usa Admin SDK (bypass rules) porque el pedido
 * source puede ser de otro VDE.
 */
export const updateAsigLineStateCF = onCall(
  {
    region: REGION,
    cors: true,
    // v990 (2026-09-18, SecAudit run-1 CRITICAL #1): endurecer CF.
    // Antes: enforceAppCheck false + sin rate limit + sin role gate + sin
    // ownership check. Cualquier @shimano user (viewer, unassigned, VDE de
    // otra zona) podia spamear recycle/reject en pedidos ajenos → DoS +
    // corrupcion + auto-close forzado (closedAt set). Cambios:
    //   - enforceAppCheck: true (token reCAPTCHA v3 obligatorio).
    //   - rate limit 500/hr por user (updateAsigLineState en RATE_LIMITS).
    //   - role gate + ownership check en el core (asig-recycle-core.js:1.5+3).
    // v1058 (2026-09-24): rollback a false (sync con sapProxy — mismo incidente
    // AppCheck 401). Rate limit + role gate + ownership check siguen activos.
    enforceAppCheck: false,
  },
  async (request) => {
    const db = getFirestore();
    // Rate limit ANTES del transaction (evita gastar reads en un abuse loop).
    if (request.auth) {
      const rl = await checkAndIncrementRateLimit(
        { fbDb: db, log: (m, e) => console.log(m, e || {}) },
        request.auth.uid,
        'updateAsigLineState',
        RATE_LIMITS.updateAsigLineState.threshold,
        RATE_LIMITS.updateAsigLineState.windowMs
      );
      if (!rl.allowed) {
        throw new HttpsError(
          'resource-exhausted',
          `updateAsigLineState rate limit alcanzado (${rl.threshold}/hr). Reset: ${rl.resetAt}`
        );
      }
    }
    try {
      return await updateAsigLineState(
        {
          fbDb: db,
          log: (msg, extra) => console.log(msg, extra || {}),
          getUserRole: async (uid) => {
            const snap = await db.doc(`roles/${uid}`).get();
            return (snap.data() || {}).role || null;
          },
        },
        request.auth ? { uid: request.auth.uid, email: request.auth.token?.email || '' } : null,
        request.data
      );
    } catch (e) {
      // SEC-M5 (HARDENING5 B2, 2026-11-19): el core `asig-recycle-core.js`
      // tira `{code, message}` con mensajes pre-sanitizados (hardcoded) —
      // esos son OK propagar. Pero un error nativo (Firestore tx) también
      // puede tener forma `{code, message}` en algunas versiones del SDK
      // con message conteniendo doc paths. Whitelist de codes canónicos
      // HttpsError: si no entra, degradamos a 'internal' + mensaje genérico.
      const SAFE_CODES = new Set([
        'unauthenticated',
        'permission-denied',
        'invalid-argument',
        'not-found',
        'failed-precondition',
        'already-exists',
        'resource-exhausted',
        'deadline-exceeded',
        'unavailable',
        'aborted',
        'out-of-range',
      ]);
      if (e && typeof e === 'object' && 'code' in e && 'message' in e) {
        const err = /** @type {{code: string, message: string, details?: any}} */ (e);
        if (SAFE_CODES.has(String(err.code))) {
          // Solo se propaga `details.errorCode` (código de negocio para el
          // mensaje del cliente, ej. INTERNO_FUERA_DE_PAREJA).
          const details =
            err.details && typeof err.details.errorCode === 'string'
              ? { errorCode: err.details.errorCode }
              : undefined;
          throw new HttpsError(/** @type {any} */ (err.code), err.message, details);
        }
      }
      console.error('[updateAsigLineStateCF:general]', e);
      throw new HttpsError('internal', 'error interno al actualizar estado');
    }
  }
);

/**
 * geminiOcrProxy — callable HTTPS (v551 SECURITY).
 * Cliente lo invoca con
 *   firebase.app().functions('southamerica-east1').httpsCallable('geminiOcrProxy')
 *   ({imageBase64, mimeType}).
 *
 * Motivo del cambio: hasta v550 el frontend leia la API key de Gemini
 * desde app_config/gemini y fetcheaba directo a
 * generativelanguage.googleapis.com. Cualquier @shimano user con
 * DevTools podia exfiltrar la key. v551 mueve la key a Secret Manager
 * y proxeya la llamada.
 *
 * Auth: caller debe estar autenticado como @shimano.com.ar o @shimano.uy
 * (validacion dentro del core). Cualquier reader vale — VDEs necesitan
 * OCRizar tickets como parte del flujo de rendiciones.
 *
 * Memory 512MiB + timeout 60s: Gemini 2.5 flash suele responder <10s
 * en imagenes de ticket estandar (~1-2 MB base64). El default de
 * onCall (256MiB, 60s) tambien alcanza pero subimos memory por si el
 * JSON.parse del response con imagenes grandes pica.
 */
export const geminiOcrProxy = onCall(
  {
    region: REGION,
    secrets: [GEMINI_API_KEY],
    cors: true,
    // v918 (2026-09-14, SecAudit Sprint 1 E1.2): App Check obligatorio.
    // Antes: false con TODO. Un IDToken robado via XSS/phishing/browser ext
    // era usable desde curl para burn Gemini credit ilimitado. Ahora exige
    // token App Check emitido por el browser via reCAPTCHA v3 (activado
    // post-login en index.html:21209 activateAppCheckOnce).
    // Rollout gradual — geminiOcrProxy es el primero (menos flow-critico).
    // Si empiezan a llegar reports de rendicion falla, chequear que el user
    // no tenga throttle 24h en reCAPTCHA (ver reference_appcheck_throttle_24h).
    // v1058 (2026-09-24): rollback a false (sync con sapProxy — mismo incidente
    // AppCheck 401 en Pablo). Rate limit sigue activo.
    enforceAppCheck: false,
    memory: '512MiB',
    timeoutSeconds: 60,
  },
  async (request) => {
    // SEC F1A-H9 (2026-11-24): rol aprobado leido server-side antes del
    // rate limit y del consumo de Gemini. El chequeo de dominio @shimano del
    // core se mantiene (no se toca gemini-ocr-core.js en este lote).
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError('unauthenticated', 'requiere login');
    }
    await _requireApprovedRole(getFirestore(), request.auth, 'gemini_ocr');
    // v939 (SecAudit MED-15): rate limit para geminiOcrProxy - cada request
    // consume tokens Gemini pagos. Sin limit, un token comprometido burnea
    // credit ilimitado.
    if (request.auth) {
      const rl = await checkAndIncrementRateLimit(
        { fbDb: getFirestore(), log: (m, e) => console.log(m, e || {}) },
        request.auth.uid,
        'geminiOcrProxy',
        RATE_LIMITS.geminiOcrProxy.threshold,
        RATE_LIMITS.geminiOcrProxy.windowMs
      );
      if (!rl.allowed) {
        throw new HttpsError(
          'resource-exhausted',
          `geminiOcrProxy rate limit alcanzado (${rl.threshold}/hr). Reset: ${rl.resetAt}`
        );
      }
    }
    try {
      return await runGeminiOcr(
        {
          fetch: globalThis.fetch,
          apiKey: GEMINI_API_KEY.value(),
          log: (msg, extra) => console.log(msg, extra || {}),
        },
        request.auth ? { uid: request.auth.uid, email: request.auth.token?.email || '' } : null,
        request.data
      );
    } catch (e) {
      // SEC-M5 (HARDENING5 B2, 2026-11-19): el mensaje de un error de red
      // puede incluir datos internos. Nunca re-propagar `err.message` crudo. Whitelist de codes canónicos
      // HttpsError; fallback `internal` + mensaje genérico ES.
      console.error('[geminiOcrProxy:general]', e);
      // Ajuste post-revisión H4: los mensajes fijos del core (imagen
      // demasiado grande, tipo no soportado, tiempo agotado) pasan; el resto
      // va genérico. Ver toClientOcrError en core/gemini-ocr-core.js.
      const safeErr = toClientOcrError(e);
      throw new HttpsError(/** @type {any} */ (safeErr.code), safeErr.message, {
        errorCode: 'GEMINI_OCR_FAILED',
      });
    }
  }
);

/**
 * expireAsigLinesTTL — cron diario 03:00 America/Argentina/Buenos_Aires (E7).
 * v1274 (2026-10-14): TTL 60d (antes 15d). Rationale Mariano: "si no se
 * confirmo en 60 dias es basura".
 * Libera lineas state='ASIG' con asigAt > 60 dias. Mueve a state='expired',
 * qtyExpired += qty, qtyOpen = 0. Cierra pedido si quedan todas las lineas
 * en 0. Escribe audit doc en `asig_ttl_log/{isoTimestamp}`.
 *
 * Efecto sistema: E3 dispara automatico por los pedido writes; stock queda
 * liberado y proximo tick E4.5 puede reasignar a otros clientes en FIFO.
 */
export const expireAsigLinesTTLCF = onSchedule(
  {
    region: REGION,
    schedule: '0 3 * * *',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 1,
    memory: '512MiB',
    timeoutSeconds: 300,
  },
  async () => {
    const db = getFirestore();
    const r = await expireAsigLinesTTL({
      fbDb: db,
      log: (msg, extra) => console.log(msg, extra || {}),
    });
    console.log('expireAsigLinesTTLCF summary', {
      pedidosScanned: r.pedidosScanned,
      linesExpired: r.expiredLines.length,
      pedidosClosed: r.pedidosClosed,
      errors: r.errors.length,
    });
    // Las reservas que vencieron por fecha no generan ningún guardado.
    try {
      const v = await recalcularVigentes({
        fbDb: db,
        FieldValue,
        log: (msg, extra) => console.log(msg, extra || {}),
      });
      console.log('recalcularVigentes summary', { skus: v.skusRecalculated });
    } catch (e) {
      console.error('recalcularVigentes error', e);
    }
  }
);

/**
 * v1280 (2026-10-14): expireStockAsignadoWaitlistsCF — cron diario 04:00 ART.
 * Elimina waitlists stock-asignado-batch con expiresAt < now (TTL 7d).
 *
 * Rationale Mariano: "cada pedido creado desde el stock asignado tiene un
 * temporizador maximo de 7 dias. Pasado esos 7 dias se elimina el pedido
 * de la lista de espera para que no reserven stock de forma indefinida".
 *
 * Al delete NO toca los pedidos originales (sus lineas ASIG siguen vivas).
 * El admin puede destildarlas despues desde el modal Stock Asignado si no
 * las quiere mas.
 */
export const expireStockAsignadoWaitlistsCF = onSchedule(
  {
    region: REGION,
    schedule: '0 4 * * *',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 1,
    memory: '256MiB',
    timeoutSeconds: 300,
  },
  async () => {
    const db = getFirestore();
    const r = await expireStockAsignadoWaitlists({
      fbDb: db,
      log: (msg, extra) => console.log(msg, extra || {}),
    });
    console.log('expireStockAsignadoWaitlistsCF summary', {
      scanned: r.scanned,
      expiredCount: r.expired.length,
      errors: r.errors.length,
    });
  }
);

/**
 * v964 (2026-09-17): auto-cancel SQs con lineas confirmed >15d.
 *
 * Fase B (shadow, default): loguea qué SQs cancelaría a
 * `sq_cancel_log_shadow/{iso}`. NO ejecuta cancel en SAP ni cambia state
 * en Firestore. Se activa por deploy sin riesgo.
 *
 * Fase C (active): cambiar `app_config/sap_sync_state.sqCancelMode='active'`.
 * Cada corrida verifica cada SQ candidata en SAP (DocumentStatus + Delivery)
 * y solo cancela las que pasan las salvaguardas. Escribe a `sq_cancel_log`
 * (audit) y `sq_cancel_skipped_log` (por qué se saltearon).
 *
 * Cron diario 04:30 America/Argentina/Buenos_Aires (después del TTL ASIG a
 * las 03:00 para no colisionar).
 */
/**
 * v1196 (2026-10-08): cierre manual bulk de SQs desde panel admin (modal
 * Stock Asignado > Limpiar SQs abiertas). Reusa helpers del core
 * sq-cancel-core: verifySqCanBeCancelled + cancelSqInSap + markLinesCancelled.
 *
 * Auth: solo admin + Mariano email. Rate-limited por el UI (confirmation
 * modal, no auto-trigger). Logea a sq_cancel_log con mode=manual_admin.
 */
export const closeSqsManuallyCF = onCall(
  {
    region: REGION,
    memory: '512MiB',
    timeoutSeconds: 540,
    secrets: [SAP_SL_PASSWORD],
    enforceAppCheck: false,
  },
  async (request) => {
    const auth = request.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    const email = (auth.token && auth.token.email) || '';
    const db = getFirestore();
    const roleSnap = await db.doc('roles/' + auth.uid).get();
    const role = roleSnap.exists ? (roleSnap.data() || {}).role : '';
    if (role !== 'admin') {
      throw new HttpsError('permission-denied', 'solo admin');
    }
    // SEC-M13 (2026-11-19): rate limiting SL login/logout. Protege contra
    // abuso de pooled SAP SL sessions.
    const _rlClose = await checkAndIncrementRateLimit(
      { fbDb: db, log: (m, extra) => console.log(m, extra || {}) },
      auth.uid,
      'closeSqsManuallyCF',
      RATE_LIMITS.closeSqsManuallyCF.threshold,
      RATE_LIMITS.closeSqsManuallyCF.windowMs
    );
    if (!_rlClose.allowed) {
      throw new HttpsError(
        'resource-exhausted',
        `Rate limit alcanzado (${_rlClose.count}/${_rlClose.threshold}). Reintentá después de ${_rlClose.resetAt}.`,
        { resetAt: _rlClose.resetAt, threshold: _rlClose.threshold }
      );
    }
    const pedidoIds = Array.isArray(request.data && request.data.pedidoIds)
      ? request.data.pedidoIds.filter(
          (/** @type {any} */ x) => typeof x === 'string' && x.length > 0
        )
      : [];
    if (pedidoIds.length === 0) {
      throw new HttpsError('invalid-argument', 'pedidoIds vacio');
    }
    if (pedidoIds.length > 100) {
      throw new HttpsError('invalid-argument', 'maximo 100 pedidos por request');
    }

    const sapCfgSnap = await db.doc('app_config/sap_integration').get();
    const sapCfg = sapCfgSnap.exists ? sapCfgSnap.data() || {} : {};
    const sl = sapCfg.serviceLayer || {};
    if (!sl.url) {
      throw new HttpsError('failed-precondition', 'SAP SL config incompleta');
    }
    const sapDeps = {
      fetch: /** @type {any} */ (globalThis.fetch),
      sapConfig: {
        url: sl.url,
        companyDB: sl.companyDB,
        userName: sl.username || sl.userName,
        password: SAP_SL_PASSWORD.value(),
      },
      log: (/** @type {string} */ msg, /** @type {any} */ extra) => console.log(msg, extra || {}),
    };
    const sapSession = await sapLogin(sapDeps);
    const slFetchFn = async (/** @type {string} */ uri, /** @type {any} */ opts) => {
      if (opts && opts.method === 'POST') {
        return await sapPost(sapSession, uri, opts.body || {}, sapDeps);
      }
      return await sapGet(sapSession, uri, sapDeps);
    };

    try {
      const r = await runSqCancelManualBulk(
        {
          fbDb: db,
          log: (msg, extra) => console.log(msg, extra || {}),
          slFetch: slFetchFn,
        },
        pedidoIds,
        email
      );
      return {
        ok: true,
        requestedCount: pedidoIds.length,
        cancelledCount: r.cancelledCount,
        skipped: r.skipped,
        errors: r.errors,
      };
    } finally {
      try {
        await sapLogout(sapSession, sapDeps);
      } catch (e) {
        console.warn('closeSqsManuallyCF: logout SL fallo', e);
      }
    }
  }
);

export const sqCancelExpiredCF = onSchedule(
  {
    region: REGION,
    schedule: '30 4 * * *',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 1,
    memory: '512MiB',
    timeoutSeconds: 540,
    secrets: [SAP_SL_PASSWORD],
  },
  async () => {
    const db = getFirestore();
    // Cargar sapConfig para posible modo active (Fase C).
    const sapCfgSnap = await db.doc('app_config/sap_integration').get();
    const sapCfg = sapCfgSnap.exists ? sapCfgSnap.data() || {} : {};
    const sl = sapCfg.serviceLayer || {};
    /** @type {any} */
    let sapSession = null;
    /** @type {any} */
    let slFetchFn;
    const wantsActive = sl && sl.url && SAP_SL_PASSWORD.value();
    if (wantsActive) {
      const stateSnap = await db.doc('app_config/sap_sync_state').get();
      const sqCancelMode = String(
        ((stateSnap.exists ? stateSnap.data() : {}) || {}).sqCancelMode || ''
      ).toLowerCase();
      if (sqCancelMode === 'active') {
        try {
          const deps = {
            fetch: /** @type {any} */ (globalThis.fetch),
            sapConfig: {
              url: sl.url,
              companyDB: sl.companyDB,
              userName: sl.username || sl.userName,
              password: SAP_SL_PASSWORD.value(),
            },
            log: (/** @type {string} */ msg, /** @type {any} */ extra) =>
              console.log(msg, extra || {}),
          };
          sapSession = await sapLogin(deps);
          // Wrapper que hace GET/POST via helpers del sap-sl-client.
          slFetchFn = async (/** @type {string} */ uri, /** @type {any} */ opts) => {
            if (opts && opts.method === 'POST') {
              return await sapPost(sapSession, uri, opts.body || {}, deps);
            }
            return await sapGet(sapSession, uri, deps);
          };
        } catch (e) {
          console.error('sqCancelExpiredCF: fallo login SL, cae a shadow', e);
          slFetchFn = undefined; // sin slFetch → runSqCancelExpired se queda en shadow
        }
      }
    }

    try {
      const r = await runSqCancelExpired({
        fbDb: db,
        log: (msg, extra) => console.log(msg, extra || {}),
        slFetch: slFetchFn,
      });
      console.log('sqCancelExpiredCF summary', {
        mode: r.mode,
        pedidosScanned: r.pedidosScanned,
        cancelled: r.cancelledCount,
        skipped: r.skipped.length,
        errors: r.errors.length,
      });
    } finally {
      if (sapSession && slFetchFn) {
        try {
          await sapLogout(sapSession, {
            fetch: /** @type {any} */ (globalThis.fetch),
            sapConfig: {
              url: sl.url,
              companyDB: sl.companyDB,
              userName: sl.username || sl.userName,
              password: SAP_SL_PASSWORD.value(),
            },
            log: () => {},
          });
        } catch (e) {
          console.warn('sqCancelExpiredCF: logout SL fallo', e);
        }
      }
    }
  }
);

/**
 * v921 (2026-09-14): auto-confirmar pedidos estancados en stage='pending' > 10 min.
 *
 * Corre cada 2 min. Query pedidos stage='pending' ordenados por confirmedAt ASC
 * (limit 100). Los que cumplen `now - confirmedAt >= minutesTimeout` (default
 * 10) reciben update({stage: 'confirmed', finalizedAt, finalizedBy: 'auto/<N>min-timeout',
 * autoConfirmed: {...}}). El trigger onPedidoConfirmedSendToSap ya existente
 * (v818) detecta la transición y arma la Sales Quotation en SAP.
 *
 * Kill switch: `app_config/auto_confirm.enabled=false` en Firestore desactiva
 * el barrido. `app_config/auto_confirm.minutesTimeout=<N>` cambia el timeout.
 *
 * Notificaciones: agrega un doc `notifications/{}` type='auto_confirm_timeout'
 * dirigido al VDE dueño del pedido — el frontend lo muestra como toast + bell.
 */
export const autoConfirmPendingPedidosCF = onSchedule(
  {
    region: REGION,
    schedule: 'every 2 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 0,
    memory: '256MiB',
    timeoutSeconds: 60,
  },
  async () => {
    const db = getFirestore();
    try {
      const r = await autoConfirmPendingPedidos({
        fbDb: db,
        FieldValue,
        log: (msg, extra) => console.log(msg, extra || {}),
      });
      console.log('autoConfirmPendingPedidosCF summary', {
        result: r.result,
        processed: r.processed,
        errors: r.errors && r.errors.length ? r.errors.length : 0,
      });
      if (r.errors && r.errors.length) {
        console.warn('autoConfirmPendingPedidosCF errors detail', r.errors);
      }
    } catch (e) {
      console.error('autoConfirmPendingPedidosCF unexpected error', e);
    }
  }
);

// v1184 (2026-10-07): resuelve clientCardCode faltantes en pedidos
// automatico cada 15 min. Previene recurrencia del bug cowork (1570 lineas
// sin cliente_code en v_pedidos_lines → Power BI "(en blanco)").
// Fuente: sap_clients + client_applications (Firestore). El script Python
// backfill_pedido_cardcode.py tambien usa sap_bp_raw BQ para el bulk.
export const resolvePedidoCardCodeCF = onSchedule(
  {
    region: REGION,
    schedule: 'every 15 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 0,
    memory: '512MiB',
    timeoutSeconds: 300,
  },
  conEstado('codigosCliente', async () => {
    const ahora = new Date();
    const r = await handleResolvePedidoCardCode({
      fbDb: getFirestore(),
      now: () => ahora,
      // Una vez por día (3 de la mañana) revisa todos los abiertos.
      completo: ahora.getUTCHours() === 6 && ahora.getUTCMinutes() < 15,
      log: (msg, extra) => console.log(msg, extra || {}),
    });
    console.log('resolvePedidoCardCodeCF summary', r);
    return {
      errores: r.writeErrors,
      detalle: r.missingCardCode
        ? `${r.missingCardCode - r.unresolved} completados, ${r.unresolved} sin resolver`
        : 'ninguno pendiente',
    };
  })
);

// (incidente Federico 2026-11-20, v1568+): reconcile pedidos app_only con
// reason='sap_item_not_found_all_lines'. Scheduler cada 15 min + fail-open
// §77 si snapshot stale/falta. Reusa trigger onPedidoConfirmedSendToSap via
// DELETE transferidoSAP (que activa el onDocumentWritten).
export const reconcilePedidosAppOnlyCF = onSchedule(
  {
    region: REGION,
    schedule: 'every 15 minutes',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 0,
    memory: '256MiB',
    timeoutSeconds: 60,
  },
  async () => {
    const db = getFirestore();
    const runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    try {
      const result = await reconcileAppOnlyCore({
        fbDb: db,
        FieldValue,
        now: Date.now,
        runId,
        log: (msg, extra) => console.log(msg, extra || {}),
        snapshotMaxAgeMs: 30 * 60 * 1000,
        maxAttempts: 5,
      });
      console.log('reconcilePedidosAppOnlyCF done', { runId, ...result });
      // Summary log a operations_log (fire-and-forget).
      try {
        await db.collection('operations_log').add({
          type: 'reconcile_app_only_run',
          runId,
          processed: result.processed,
          reDispatched: result.reDispatched,
          skipped: result.skipped,
          maxRetriesExceeded: result.maxRetriesExceeded,
          errorsCount: (result.errors || []).length,
          timestamp: new Date(),
        });
      } catch (_logErr) {
        /* non-fatal */
      }
    } catch (e) {
      console.error('reconcilePedidosAppOnlyCF uncaught', {
        runId,
        err: (e && e.message) || String(e),
        stack: (e && e.stack && e.stack.split('\n').slice(0, 3).join('\n')) || null,
      });
    }
  }
);

// v616 (2026-08-25): Panel de Control iter 5 — health check pasivo SAP SL.
// Pinguea /Login cada 5 min + mide latencia. Escribe app_config/sap_sl_health.
export const checkSapSlHealthCF = onSchedule(
  {
    region: REGION,
    schedule: 'every 5 minutes',
    secrets: [SAP_SL_PASSWORD],
    retryCount: 0,
    memory: '256MiB',
    timeoutSeconds: 60,
  },
  // Mejora de velocidad 7: de noche y los domingos, cada 30 min. No anota en
  // sync_status: la última corrida sale de su propio documento.
  conHorario(
    {
      getDb: getFirestore,
      clave: 'saludSap',
      cadaMinFuera: 30,
      leerUltima: async (db) =>
        (await db.doc('app_config/sap_sl_health').get()).data()?.lastCheckAt || null,
    },
    async () => {
      const db = getFirestore();
      const sapCfgSnap = await db.doc('app_config/sap_integration').get();
      const sapCfg = sapCfgSnap.data() || {};
      const sl = sapCfg.serviceLayer || {};
      if (!sl.url || !sl.companyDB) {
        console.warn('checkSapSlHealthCF skip: sap_integration.serviceLayer no configurado');
        return;
      }
      try {
        await runSapSlHealthCheck({
          fbDb: db,
          fetch: globalThis.fetch,
          sapConfig: {
            url: sl.url,
            companyDB: sl.companyDB,
            userName: sl.username || sl.userName,
            password: SAP_SL_PASSWORD.value(),
          },
          log: (msg, extra) => console.log(msg, extra || {}),
        });
      } catch (e) {
        // No hacer throw: si el health check falla, el propio error queda escrito
        // en el doc por runSapSlHealthCheck. Un throw solo llenaria CF errors log
        // sin agregar valor.
        console.warn('checkSapSlHealthCF unexpected error:', e);
      }
    }
  )
);

export const dailyFirestoreBackup = onSchedule(
  {
    region: REGION,
    schedule: '0 2 * * *',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 2,
    memory: '256MiB',
    timeoutSeconds: 540,
  },
  conEstado('respaldo', async () => {
    // Dynamic import (CJS interop): puede venir como .default o directo.
    const firestorePkg = await import('@google-cloud/firestore');
    const v1 = (firestorePkg.default || firestorePkg).v1;
    const client = new v1.FirestoreAdminClient();
    await runDailyBackup({
      projectId: PROJECT_ID,
      bucketName: BACKUP_BUCKET,
      now: () => new Date(),
      exportDocuments: async (request) => {
        const [operation] = await client.exportDocuments(request);
        return { name: operation.name || undefined };
      },
      log: (msg, extra) => console.log(msg, extra || {}),
    });
    return { detalle: 'respaldo iniciado' };
  })
);

/**
 * setupGetMovimientos — v829 (2026-09-08)
 *
 * Callable proxy que consulta SETUP WMS API para traer el estado logistico
 * de pedidos (endpoint /GetMovimientosSalida). Alimenta el modal "Deposito"
 * de la app vendedores que muestra "PREPARACIÓN DE PEDIDO" vs "DESPACHO"
 * por cada pedido en el deposito.
 *
 * Config:
 * - URL: https://nur-integra.setuponline.com.ar/ (prod, unico ambiente con data)
 * - Auth: POST /CreateToken con {Username: 'nur', Password: secret}
 * - Fetch: GET /GetMovimientosSalida con body JSON (requiere node:http para
 *   bypass de restriccion GET-con-body de fetch standard).
 *
 * Input (request.data):
 *   - dias: number (default 60) - ventana temporal a consultar
 *   - cardCode?: string - filtro opcional por destinatario (SAP CardCode)
 *
 * Output:
 *   - { movimientos: [...] } - array de movimientos flat con la estructura
 *     documentada en scripts de probe (id_nota_de_venta, comprobante, etc).
 *
 * Autorizacion:
 *   - Requiere request.auth (usuario logueado)
 *   - v928 (2026-09-14, SecAudit Sprint 1 E1.7 HIGH-10): domain gate
 *     @shimano.com.ar/@shimano.uy + role check contra roles/{uid}.
 *     Rechaza unassigned/viewer + roles no-Shimano. Antes: cualquier
 *     authenticated user enumeraba 365d de shipments SETUP por cualquier
 *     cardCode -> logistics data exfil + SETUP API quota burn.
 *   - v994 (2026-09-18, SecAudit run-1 HIGH #3): scope filterCardCode a
 *     caller vendor cuando role='vendedor'. Cierra el TODO Sprint 2:
 *     vendedor solo puede consultar movimientos de clientes cuyo
 *     client_master.assignedVendor matchea roles/{uid}.vendor.
 *     Admin/gerente/interno sin restriccion.
 *
 * Ver Desktop\SETUP-INTEGRACION\scripts\probe-setup-api.mjs para diagnóstico
 * empírico de la API.
 */
export const setupGetMovimientos = onCall(
  {
    region: REGION,
    secrets: [SETUP_API_PASSWORD],
    cors: true,
    enforceAppCheck: false,
    memory: '512MiB',
    timeoutSeconds: 300,
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError('unauthenticated', 'Login required');
    }
    // v928 (SecAudit E1.7 HIGH-10): domain gate + role check.
    const _db = getFirestore();
    const _email = String(request.auth.token?.email || '').toLowerCase();
    if (!(_email.endsWith('@shimano.com.ar') || _email.endsWith('@shimano.uy'))) {
      throw new HttpsError('permission-denied', 'Solo @shimano.com.ar o @shimano.uy');
    }
    const _roleSnap = await _db.doc(`roles/${request.auth.uid}`).get();
    const _roleData = _roleSnap.data() || {};
    const _role = _roleData.role || null;
    const _callerVendor = _roleData.vendor || null;
    if (!['admin', 'gerente', 'vendedor', 'interno'].includes(_role)) {
      throw new HttpsError(
        'permission-denied',
        `Rol ${_role} no autorizado para setupGetMovimientos`
      );
    }
    // v1174 (audit 2026-10-07, Security H-02): rate limit per caller.
    // 50/hr es generoso para uso legitimo (abrir Depósito 2-3x/día) y corta
    // scraping sostenido (compromised VDE extrayendo 365d cross-cartera).
    const _rlSetup = await checkAndIncrementRateLimit(
      { fbDb: _db, log: (m, e) => console.log(m, e || {}) },
      request.auth.uid,
      'setupGetMovimientos',
      RATE_LIMITS.setupGetMovimientos.threshold,
      RATE_LIMITS.setupGetMovimientos.windowMs
    );
    if (!_rlSetup.allowed) {
      throw new HttpsError(
        'resource-exhausted',
        `setupGetMovimientos rate limit alcanzado (${_rlSetup.threshold}/hr). Reset: ${_rlSetup.resetAt}`
      );
    }
    console.log('setupGetMovimientos OK gate', {
      uid: request.auth.uid,
      email: _email,
      role: _role,
      cardCode: String((request.data && request.data.cardCode) || '').trim() || null,
    });

    const SETUP_URL = 'https://nur-integra.setuponline.com.ar';
    const SETUP_USER = 'nur';
    // v835 (2026-09-08): dias hasta 365 (1 año). Timeout CF subido a 300s
    // porque SETUP tarda mucho con rangos amplios + productos cache warm-up.
    const dias = Math.min(365, Number(request.data && request.data.dias) || 60);
    const filterCardCode = String((request.data && request.data.cardCode) || '').trim();

    // v994 (2026-09-18, SecAudit run-1 HIGH #3): scope cardCode a caller
    // vendor cuando role='vendedor'. Antes: cualquier VDE podia pasar el
    // cardCode de un cliente ajeno y ver 365d de shipments SETUP → competitor
    // territory intel + patterns de compra por cliente. Admin/gerente/interno
    // mantienen acceso amplio (necesitan queries cross-vendor para
    // troubleshoot logistico).
    // Reglas para role='vendedor':
    //   1. Con cardCode: fetch client_master/{cardCode}.assignedVendor y
    //      comparar case-insensitive con _callerVendor. Mismatch -> deny.
    //      client_master doc ausente: fail closed (asumimos no autorizado).
    //   2. Sin cardCode: el modal Deposito llama sin cardCode para traer
    //      "todos los shipments recientes" (v836 flow). NO tiramos error —
    //      en su lugar, marcamos _scopeAllToVendorCartera=true y al final
    //      filtramos los movimientos server-side por client_master.assignedVendor.
    //      El vendedor solo ve shipments de clientes de su cartera.
    const _norm = (/** @type {any} */ s) =>
      String(s || '')
        .trim()
        .toUpperCase();
    let _scopeAllToVendorCartera = false;
    if (_role === 'vendedor') {
      if (!_callerVendor) {
        throw new HttpsError(
          'failed-precondition',
          'roles/{uid}.vendor no seteado — pedirle al admin que asigne vendorKey'
        );
      }
      if (filterCardCode) {
        const _cmSnap = await _db.doc(`client_master/${filterCardCode}`).get();
        const _cmData = _cmSnap.data() || {};
        const _clientVendor = _cmData.assignedVendor || null;
        if (!_clientVendor || _norm(_clientVendor) !== _norm(_callerVendor)) {
          console.warn('setupGetMovimientos DENY cardCode scope', {
            uid: request.auth.uid,
            callerVendor: _callerVendor,
            cardCode: filterCardCode,
            clientVendor: _clientVendor,
          });
          throw new HttpsError(
            'permission-denied',
            `cardCode ${filterCardCode} no pertenece a tu cartera`
          );
        }
      } else {
        _scopeAllToVendorCartera = true;
      }
    }

    // v830 (2026-09-08): cache TTL 30 min declarado a module-scope arriba
    // (setupProductosCache / setupProductosCacheAt). Reset si expiro.
    if (setupProductosCacheAt && Date.now() - setupProductosCacheAt > 30 * 60 * 1000) {
      setupProductosCache = null;
      setupProductosCacheAt = 0;
    }

    try {
      // 1) Login → Bearer token
      const rLogin = await globalThis.fetch(`${SETUP_URL}/CreateToken`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ Username: SETUP_USER, Password: SETUP_API_PASSWORD.value() }),
      });
      if (!rLogin.ok) {
        const body = await rLogin.text().catch(() => '');
        throw new HttpsError(
          'internal',
          `SETUP login failed status=${rLogin.status} body=${body.slice(0, 200)}`
        );
      }
      const authBody = await rLogin.json();
      const token = authBody.Token || authBody.token || authBody.access_token;
      if (!token) {
        throw new HttpsError('internal', 'SETUP no devolvio token');
      }

      // 2) Fetch movimientos — GET con body via node:http bypass.
      // fetch nativo (undici) valida spec y rechaza body en GET. Usamos
      // Node http/https directo para pasar body con method GET.
      //
      // v838 (2026-09-08): PAGINACION POR VENTANAS SEMANALES para eludir el
      // hard-limit de 500 lineas por respuesta que impone SETUP (probado
      // empiricamente 2026-09-08 en probe-por-que-10.mjs). Ningun parametro
      // estandar de paginacion funciona (LimitCount, Offset, Page, Skip, etc.);
      // pero Fecha_desde/Fecha_hasta SI filtra correctamente. Estrategia:
      // trocear el rango pedido en ventanas de 7 dias y hacer requests en
      // paralelo. Cada semana usualmente cabe muy debajo de 500 lineas
      // (probe mostro 180 lineas en 7d recientes = ok con margen). Luego
      // dedup por (id_nota + fecha + comprobante + idproducto) al mergear.
      const https = await import('node:https');
      const { URL } = await import('node:url');
      // v865 (2026-09-11): "today" ancla en TIMEZONE AR (SETUP publica fechas
      // en calendario AR). Antes usabamos new Date() → UTC. Cuando la CF corria
      // entre 21:00-24:00 AR (00:00-03:00 UTC del dia siguiente), la ventana
      // 0 tenia `hasta = tomorrow_AR` y SETUP no devolvia nada de HOY porque
      // el filtro es inclusive-inclusive por dia calendario. Ahora `today` se
      // calcula formateado en TZ AR → matchea el dia que espera SETUP.
      // Extra bonus: logs y consumers ven la fecha AR correcta.
      const todayARStr = new Date()
        .toLocaleString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
        .slice(0, 10); // YYYY-MM-DD
      // Anclamos "today" a las 12:00 UTC del mismo dia AR (evita salt de dia
      // por rounding a medianoche UTC durante las restas de 7d).
      const today = new Date(todayARStr + 'T12:00:00Z');
      const WINDOW_DIAS = 7;

      /** @type {{desde: string, hasta: string}[]} */
      const windows = [];
      for (let offset = 0; offset < dias; offset += WINDOW_DIAS) {
        const hastaD = new Date(today.getTime() - offset * 24 * 60 * 60 * 1000);
        const desdeD = new Date(
          today.getTime() - Math.min(offset + WINDOW_DIAS, dias) * 24 * 60 * 60 * 1000
        );
        windows.push({
          desde: desdeD.toISOString().slice(0, 10),
          hasta: hastaD.toISOString().slice(0, 10),
        });
      }
      console.log(
        `setupGetMovimientos: dias=${dias} → ${windows.length} ventanas semanales (today AR=${todayARStr})`
      );

      const u = new URL(`${SETUP_URL}/GetMovimientosSalida`);

      /**
       * Fetch una ventana. Devuelve el array de lineas o null en caso de error
       * transitorio (para no bloquear las otras ventanas).
       * @param {{desde: string, hasta: string}} w
       * @returns {Promise<any[]>}
       */
      async function fetchWindow(w) {
        const filtros = {
          ID_Nota_de_venta: '',
          ID_Cliente: '',
          ID_Destinatario: filterCardCode,
          Codigo_deposito: 1,
          Fecha_desde: w.desde,
          Fecha_hasta: w.hasta,
        };
        const bodyStr = JSON.stringify(filtros);
        try {
          /** @type {{status: number, body: string}} */
          const resp = await new Promise((resolve, reject) => {
            const req = https.request(
              {
                hostname: u.hostname,
                port: u.port || 443,
                path: u.pathname,
                method: 'GET',
                headers: {
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(bodyStr),
                  Authorization: `Bearer ${token}`,
                },
              },
              (r) => {
                /** @type {Buffer[]} */
                const chunks = [];
                r.on('data', (/** @type {Buffer} */ c) => chunks.push(c));
                r.on('end', () =>
                  resolve({
                    status: r.statusCode || 0,
                    body: Buffer.concat(chunks).toString('utf-8'),
                  })
                );
              }
            );
            req.on('error', reject);
            req.write(bodyStr);
            req.end();
          });
          if (resp.status !== 200) {
            console.warn(
              `setupGetMovimientos: ventana ${w.desde}→${w.hasta} status=${resp.status} body=${resp.body.slice(0, 120)}`
            );
            return [];
          }
          const parsed = JSON.parse(resp.body);
          const data = parsed.VFPData;
          if (!data) {
            // v1071 (2026-09-25): log detallado del body cuando falta VFPData.
            // Antes solo se logueaba "sin VFPData" — sin forma de distinguir
            // body vacío vs error message vs formato distinto. Con esto, si
            // SETUP empieza a devolver algo raro para la ventana más reciente
            // (bug intermitente reportado 2026-09-25 Mariano), queda el body
            // preview en logs para diagnóstico rápido.
            const _topKeys = Object.keys(parsed || {})
              .slice(0, 10)
              .join(',');
            const _preview = resp.body.slice(0, 400).replace(/\s+/g, ' ');
            console.log(
              `setupGetMovimientos: ventana ${w.desde}→${w.hasta} sin VFPData ` +
                `(topKeys=[${_topKeys}] bodyLen=${resp.body.length} bodyPreview=${_preview})`
            );
            return [];
          }
          const arrKey = Object.keys(data).find((k) => Array.isArray(data[k]));
          const rows = arrKey ? data[arrKey] : [];
          console.log(`setupGetMovimientos: ventana ${w.desde}→${w.hasta} → ${rows.length} lineas`);
          return rows;
        } catch (err) {
          console.warn(
            `setupGetMovimientos: ventana ${w.desde}→${w.hasta} error=${err && err.message}`
          );
          return [];
        }
      }

      // Fetch en paralelo (12 semanas × ~2s c/u ≈ 3s wall-clock con paralelismo).
      const perWindow = await Promise.all(windows.map(fetchWindow));

      // Dedup por composite key. Ventanas adyacentes pueden solapar en el borde
      // (Fecha_desde/hasta inclusivos ambos), asi que una misma linea podria
      // aparecer 2 veces. Key = id_nota + fecha + comprobante + idproducto +
      // cantidad para minimizar colisiones falsas.
      const seen = new Set();
      /** @type {any[]} */
      const arr = [];
      let dupsCount = 0;
      for (const lines of perWindow) {
        for (const m of lines) {
          const key = `${m.id_nota_de_venta}|${m.fecha}|${m.comprobante}|${m.idproducto}|${m.cantidad}`;
          if (seen.has(key)) {
            dupsCount++;
            continue;
          }
          seen.add(key);
          arr.push(m);
        }
      }
      console.log(
        `setupGetMovimientos: total ${arr.length} lineas post-dedup (dedup=${dupsCount} dup)`
      );

      if (arr.length === 0) {
        return { movimientos: [], notasCount: 0 };
      }

      // 4) v830 (2026-09-08): fetch /GetProductos si no esta en cache.
      // SETUP tipa cada producto con tipo_mercaderia: 1=Fishing, 2=Bike.
      // Necesario para clasificar cada nota como BIKE/FISHING/MIXTO.
      if (!setupProductosCache) {
        console.log('setupGetMovimientos: cargando cache productos desde SETUP');
        const rProds = await new Promise((resolve, reject) => {
          const uProds = new URL(`${SETUP_URL}/GetProductos`);
          const req = https.request(
            {
              hostname: uProds.hostname,
              port: uProds.port || 443,
              path: uProds.pathname,
              method: 'GET',
              headers: { Authorization: `Bearer ${token}` },
            },
            (r) => {
              /** @type {Buffer[]} */
              const chunks = [];
              r.on('data', (/** @type {Buffer} */ c) => chunks.push(c));
              r.on('end', () =>
                resolve({
                  status: r.statusCode || 0,
                  body: Buffer.concat(chunks).toString('utf-8'),
                })
              );
            }
          );
          req.on('error', reject);
          req.end();
        });
        if (rProds.status === 200) {
          const pParsed = JSON.parse(rProds.body);
          const pData = pParsed.VFPData;
          const pKey = pData && Object.keys(pData).find((k) => Array.isArray(pData[k]));
          const productos = pKey ? pData[pKey] : [];
          /** @type {Record<string, 'B'|'F'|'?'>} */
          const map = {};
          for (const p of productos) {
            const t = String(p.tipo_mercaderia || '');
            map[p.codigo_producto] = t === '2' ? 'B' : t === '1' ? 'F' : '?';
          }
          setupProductosCache = map;
          setupProductosCacheAt = Date.now();
          console.log(`setupGetMovimientos: cache productos ${productos.length} items`);
        } else {
          console.warn(
            `setupGetMovimientos: /GetProductos fallo status=${rProds.status}, sin clasificacion division`
          );
          setupProductosCache = {};
        }
      }
      const prodMap = setupProductosCache || {};

      // 5) Agregar por id_nota_de_venta — 1 fila = 1 nota (con contadores).
      // Rastreamos cuantos productos son BIKE vs FISHING para asignar division.
      // v837 (2026-09-08): FIX — antes se guardaba el PRIMER comprobante visto,
      // perdiendo el estado DESPACHO cuando una nota tiene tanto PREPARACION
      // como DESPACHO (pedido armado + despachado). Ahora trackeamos ambos y
      // priorizamos DESPACHO como estado final. Tambien la fecha se toma
      // como el MAX de todas las lineas (fecha del ultimo evento).
      const byNota = new Map();
      for (const m of arr) {
        const k = m.id_nota_de_venta || '(sin-nota)';
        if (!byNota.has(k)) {
          byNota.set(k, {
            id_nota_de_venta: k,
            fecha: m.fecha,
            fecha_desde: m.fecha,
            cliente: m.cliente,
            destinatario: m.destinatario,
            iddestinatario: m.iddestinatario,
            deposito: m.deposito,
            zona: m.zona,
            ubicacion: m.ubicacion,
            items_count: 0,
            cantidad_total: 0,
            _bikeCount: 0,
            _fishingCount: 0,
            _unknownCount: 0,
            _hasPreparacion: false,
            _hasDespacho: false,
            _hasOtro: null,
          });
        }
        const acc = byNota.get(k);
        acc.items_count += 1;
        acc.cantidad_total += Number(m.cantidad || 0);
        const tipo = prodMap[m.idproducto] || '?';
        if (tipo === 'B') acc._bikeCount++;
        else if (tipo === 'F') acc._fishingCount++;
        else acc._unknownCount++;
        // Track comprobante flags
        const comp = String(m.comprobante || '').toUpperCase();
        if (comp === 'DESPACHO') acc._hasDespacho = true;
        else if (comp === 'PREPARACIÓN DE PEDIDO' || comp === 'PREPARACION DE PEDIDO')
          acc._hasPreparacion = true;
        else if (comp) acc._hasOtro = m.comprobante;
        // Fecha = max de todas las lineas (mas reciente)
        if (m.fecha && (!acc.fecha || String(m.fecha) > String(acc.fecha))) {
          acc.fecha = m.fecha;
        }
        if (m.fecha && (!acc.fecha_desde || String(m.fecha) < String(acc.fecha_desde))) {
          acc.fecha_desde = m.fecha;
        }
      }

      // 6) Asignar division consolidada por nota + limpiar campos internos.
      // v837: comprobante final = DESPACHO si la nota tuvo evento DESPACHO
      // (estado final), sino PREPARACION DE PEDIDO, sino el "otro" observado.
      const movimientos = Array.from(byNota.values())
        .map((n) => {
          let division = 'DESCONOCIDO';
          if (n._bikeCount > 0 && n._fishingCount === 0) division = 'BIKE';
          else if (n._fishingCount > 0 && n._bikeCount === 0) division = 'FISHING';
          else if (n._bikeCount > 0 && n._fishingCount > 0) division = 'MIXTO';
          let comprobanteFinal;
          if (n._hasDespacho) comprobanteFinal = 'DESPACHO';
          else if (n._hasPreparacion) comprobanteFinal = 'PREPARACIÓN DE PEDIDO';
          else comprobanteFinal = n._hasOtro || '';
          return {
            id_nota_de_venta: n.id_nota_de_venta,
            fecha: n.fecha,
            fecha_desde: n.fecha_desde,
            comprobante: comprobanteFinal,
            cliente: n.cliente,
            destinatario: n.destinatario,
            iddestinatario: n.iddestinatario,
            deposito: n.deposito,
            zona: n.zona,
            ubicacion: n.ubicacion,
            items_count: n.items_count,
            cantidad_total: n.cantidad_total,
            division,
            bike_items: n._bikeCount,
            fishing_items: n._fishingCount,
            unknown_items: n._unknownCount,
            has_preparacion: n._hasPreparacion,
            has_despacho: n._hasDespacho,
          };
        })
        .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));

      // v994 (SecAudit run-1 HIGH #3): si el caller es vendedor sin cardCode
      // explicito, filtrar server-side por su cartera antes de retornar. Sin
      // este filtro el vendedor seguiria viendo TODOS los shipments de todos
      // los clientes (bug exfil de v829-v993). Query batch a client_master
      // por los cardCodes unicos de la respuesta SETUP, indexar por
      // assignedVendor, y matchear.
      let _finalMovimientos = movimientos;
      if (_scopeAllToVendorCartera) {
        const _cardCodes = Array.from(
          new Set(movimientos.map((m) => String(m.destinatario || '').trim()).filter(Boolean))
        );
        // Firestore no permite `in` con >30 items — chunkear (o all-fetch si
        // son pocos). Total cardCodes tipicos por ventana 60d ~50-200.
        /** @type {Map<string, string>} */
        const _vendorByCardCode = new Map();
        const CHUNK = 30;
        for (let i = 0; i < _cardCodes.length; i += CHUNK) {
          const chunk = _cardCodes.slice(i, i + CHUNK);
          const _qs = await _db.collection('client_master').where('__name__', 'in', chunk).get();
          _qs.forEach((/** @type {any} */ d) => {
            const av = (d.data() || {}).assignedVendor;
            if (av) _vendorByCardCode.set(d.id, _norm(av));
          });
        }
        const _callerVendorNorm = _norm(_callerVendor);
        const _preFilterCount = movimientos.length;
        _finalMovimientos = movimientos.filter((m) => {
          const cc = String(m.destinatario || '').trim();
          if (!cc) return false;
          const av = _vendorByCardCode.get(cc);
          return av === _callerVendorNorm;
        });
        console.log(
          `setupGetMovimientos: vendor scope filter ${_preFilterCount} → ${_finalMovimientos.length} notas (callerVendor=${_callerVendor})`
        );
      }

      // v865 (2026-09-11): log de max fecha para detectar "SETUP dejo de publicar".
      // Si Mariano ve la app sin data nueva, este log confirma si SETUP mismo
      // esta stale (max fecha vieja) o si el problema es cache/render client-side.
      const maxFecha =
        _finalMovimientos.length > 0 ? String(_finalMovimientos[0].fecha || '').slice(0, 10) : null;
      const minFecha =
        _finalMovimientos.length > 0
          ? String(_finalMovimientos[_finalMovimientos.length - 1].fecha || '').slice(0, 10)
          : null;
      const totalDespachos = _finalMovimientos.filter((m) => m.comprobante === 'DESPACHO').length;
      console.log(
        `setupGetMovimientos: retornando ${_finalMovimientos.length} notas (${totalDespachos} despachos) desde=${minFecha} hasta=${maxFecha}`
      );

      return {
        movimientos: _finalMovimientos,
        notasCount: _finalMovimientos.length,
        lineasTotales: arr.length,
        maxFecha,
        minFecha,
        fetchedAtIso: new Date().toISOString(),
      };
    } catch (e) {
      // SEC-M5 (HARDENING5 B2, 2026-11-19): fetch a sistema SETUP externo
      // puede fallar con mensajes que incluyen URL + body. Log full al
      // servidor; mensaje generico ES al cliente.
      if (e instanceof HttpsError) throw e;
      console.error('[setupGetMovimientos:general]', e);
      throw new HttpsError('internal', 'error al procesar movimientos');
    }
  }
);

/**
 * onRendicionCreatedCheckDuplicate — trigger onCreate en rendiciones/{id}.
 *
 * Contexto: audit agosto/septiembre 2026 detecto pagos duplicados por la
 * misma boleta ($28.600 de mas en un mes). Root cause: la unica barrera
 * era el ojo del aprobador. Este trigger corre server-side (no bypasseable
 * desde el cliente) y marca la rendicion como 'duplicado_detectado' si
 * detecta match FUERTE contra una rendicion approved/pending del mismo
 * owner en los ultimos 90 dias.
 *
 * Logica core: functions/core/rendicion-duplicate-core.js (testeable con
 * mocks Firestore, no requiere emulador).
 *
 * Feature flag: app_config/rendiciones_config.antiDuplicadoEnabled (default
 * true si el doc no existe). Cuando OFF, el trigger solo popula el campo
 * ticketNormalizado (para no perder datos), pero NO bloquea. Permite apagar
 * el bloqueo desde Firestore Console sin redeploy.
 */
export const onRendicionCreatedCheckDuplicate = onDocumentCreated(
  {
    region: REGION,
    document: 'rendiciones/{docId}',
    retry: false,
    memory: '256MiB',
    timeoutSeconds: 30,
  },
  async (event) => {
    const data = event.data?.data();
    if (!data) return;
    const db = getFirestore();
    try {
      const result = await checkNewRendicionDuplicate(event.params.docId, data, {
        db,
        FieldValue,
        log: (msg, extra) => console.log(msg, extra || {}),
        isEnabled: async () => {
          try {
            const snap = await db.doc('app_config/rendiciones_config').get();
            if (!snap.exists) return true; // default enabled si no hay config
            const d = snap.data() || {};
            return d.antiDuplicadoEnabled !== false; // solo false explicito lo apaga
          } catch (_e) {
            return true; // en duda, enabled
          }
        },
      });
      console.log('[antidup] result', { docId: event.params.docId, ...result });
    } catch (e) {
      console.error('[antidup] error', e);
      // NO re-throw: retry:false + no queremos que fallos aca frenen el flow.
    }
  }
);

/**
 * onVisitCreatedDenormToClientMaster — v1056 (2026-09-24).
 * Trigger onCreate en visits/{id}. Copia los atributos comerciales de la
 * visita (fidelidad, tamanos[], especializaciones[], canalCompra, tipoVenta +
 * ponderaciones) al doc `client_master.{docId}` como subobjeto `lastVisit`.
 *
 * Motivación: pedido Mariano 2026-09-24 — hoy esos campos solo viven en cada
 * doc de `visits` (append-only). La app y PowerBI necesitan leer el "estado
 * actual" de un cliente (última fidelidad, último tipo, etc.) sin agregar
 * visits en cada query. Este trigger denormaliza al doc del cliente con
 * regla "última visita gana" (LWW por `visit.fecha`).
 *
 * Guard temporal LWW: si la visita nueva tiene fecha anterior al lastVisit
 * ya guardado, skip. Cubre backfill fuera de orden y retries del runtime.
 *
 * Core testeable: functions/core/denorm-visit-to-client-master-core.js
 */
export const onVisitCreatedDenormToClientMaster = onDocumentCreated(
  {
    region: REGION,
    document: 'visits/{visitId}',
    retry: false,
    memory: '256MiB',
    timeoutSeconds: 30,
  },
  async (event) => {
    const visit = event.data?.data();
    if (!visit) return;
    const db = getFirestore();
    try {
      const result = await denormVisitToClientMaster(
        { visit, visitId: event.params.visitId },
        { db, FieldValue, log: (msg, extra) => console.log(msg, extra || {}) }
      );
      console.log('[denorm-visit] result', { visitId: event.params.visitId, ...result });
    } catch (e) {
      console.error('[denorm-visit] error', e);
      // NO re-throw: retry:false + no queremos que fallos aca frenen el flow
      // de visitas (que sigue funcionando con lectura directa de la colección).
    }
  }
);

// v1005 (2026-09-22): Planner Kanban section — trigger email on column transition.
// Idempotencia via pedido.plannerEmails.{column}.sentAt.
// Deploy pending human approval — see Task 5 of Planner Kanban plan.
export const onPlannerStageChanged = onDocumentWritten(
  {
    document: 'pedidos/{id}',
    region: REGION,
    secrets: [GMAIL_APP_PASSWORD],
  },
  async (event) => {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: 'bot.shimano.pesca@gmail.com',
        pass: GMAIL_APP_PASSWORD.value(),
      },
    });

    try {
      return await handlePlannerStageChanged(event, {
        db: getFirestore(),
        transporter,
        log: console,
        now: () => new Date(),
      });
    } catch (err) {
      console.error('onPlannerStageChanged failed:', err);
      // NEVER throw — retries would duplicate emails when the send actually succeeded.
      return { skipped: 'error', error: err?.message };
    }
  }
);

// v1005 (2026-09-22): Callable to re-send Planner column-entry email.
// Mariano only. Clears plannerEmails.{col}.sentAt so the stage handler re-fires.
// Deploy pending human approval.
export const resendPlannerEmail = onCall(
  { region: REGION, secrets: [GMAIL_APP_PASSWORD] },
  async (request) => {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: 'bot.shimano.pesca@gmail.com', pass: GMAIL_APP_PASSWORD.value() },
    });
    const db = getFirestore();
    try {
      return await handleResendPlannerEmail(request.data, request.auth ?? null, {
        db,
        stageHandler: (event) =>
          handlePlannerStageChanged(event, {
            db,
            transporter,
            log: console,
            now: () => new Date(),
          }),
        log: console,
      });
    } catch (err) {
      // SEC-M5 (HARDENING5 B2, 2026-11-19): el fallback previo exponía
      // `err?.message` en el campo `details` del HttpsError (que el SDK
      // callable sí entrega al cliente), que podía incluir datos internos
      // del proveedor de correo. Log full server-side; sin `details`.
      const SAFE_CODES = new Set([
        'unauthenticated',
        'permission-denied',
        'invalid-argument',
        'not-found',
        'failed-precondition',
        'resource-exhausted',
        'deadline-exceeded',
        'unavailable',
        'aborted',
      ]);
      if (err?.code && err?.message && SAFE_CODES.has(String(err.code))) {
        throw new HttpsError(err.code, err.message);
      }
      console.error('[resendPlannerEmail:general]', err);
      throw new HttpsError('internal', 'reenvio fallo, reintenta en unos segundos');
    }
  }
);

/**
 * v1050 (2026-09-23): triggerPlannerSync — callable para forzar manualmente
 * las 3 syncs SAP → Firestore que alimentan el Planner Kanban (Invoices +
 * Orders + Payments). Pedido Mariano: cuando genera una SO/factura/cobranza
 * en SAP no quiere esperar hasta 15min al próximo tick del schedule.
 *
 * Gate: admin | gerente | interno (mismos roles que ven el Planner completo).
 * Ejecuta las 3 syncs EN SERIE (no paralelo — cada una hace su propio SL
 * login/logout, y la SL company tiene throttling para sesiones concurrentes).
 * Retorna summary de cada una.
 */
export const triggerPlannerSync = onCall(
  {
    region: REGION,
    memory: '512MiB',
    timeoutSeconds: 300,
    secrets: [SAP_SL_PASSWORD],
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError('unauthenticated', 'Login requerido');
    }
    const db = getFirestore();
    const roleSnap = await db.doc(`roles/${request.auth.uid}`).get();
    const role = (roleSnap.data() || {}).role || null;
    if (!['admin', 'gerente', 'interno'].includes(role)) {
      throw new HttpsError('permission-denied', `Rol ${role || 'sin rol'} no puede forzar sync`);
    }
    // v1174 (audit 2026-10-07, Security H-03): rate limit por caller. 20/hr
    // es generoso para refresco manual legitimo + corta spam que degrade SL
    // concurrent-session throttling para toda la org (4 SL login/logout por
    // run).
    const _rlPs = await checkAndIncrementRateLimit(
      { fbDb: db, log: (m, e) => console.log(m, e || {}) },
      request.auth.uid,
      'triggerPlannerSync',
      RATE_LIMITS.triggerPlannerSync.threshold,
      RATE_LIMITS.triggerPlannerSync.windowMs
    );
    if (!_rlPs.allowed) {
      throw new HttpsError(
        'resource-exhausted',
        `triggerPlannerSync rate limit alcanzado (${_rlPs.threshold}/hr). Reset: ${_rlPs.resetAt}`
      );
    }
    const sapCfgSnap = await db.doc('app_config/sap_integration').get();
    const sapCfg = sapCfgSnap.data() || {};
    const sl = sapCfg.serviceLayer || {};
    if (!sl.url || !sl.companyDB) {
      throw new HttpsError('failed-precondition', 'sap_integration.serviceLayer incompleto');
    }
    const deps = {
      fetch: globalThis.fetch,
      sapConfig: {
        url: sl.url,
        companyDB: sl.companyDB,
        userName: sl.username || sl.userName,
        password: SAP_SL_PASSWORD.value(),
      },
      fbDb: db,
      FieldValue,
      log: (/** @type {string} */ msg, /** @type {Record<string, unknown>} */ extra) =>
        console.log('[triggerPlannerSync]', msg, extra || {}),
    };
    /** @type {{invoices: any, orders: any, payments: any, closures: any, errors: Array<{step: string, message: string}>}} */
    const summary = { invoices: null, orders: null, payments: null, closures: null, errors: [] };
    try {
      const r = await syncSapInvoices(deps);
      summary.invoices = {
        mode: r.mode,
        invoicesRead: r.invoicesRead,
        matches: r.matches.length,
        orphans: r.orphans.length,
        errors: r.errors.length,
      };
      const logId = new Date().toISOString().replace(/[:.]/g, '-');
      await db
        .collection('sap_sync_log')
        .doc(logId)
        .set({
          ranAt: new Date().toISOString(),
          manualTrigger: true,
          triggeredBy: request.auth.uid,
          ...r,
        });
    } catch (e) {
      // SEC-M5 (HARDENING5 B2, 2026-11-19): el summary se retorna al cliente
      // (admin/gerente/interno). Los cores sync-* tiran errors con URL SL,
      // companyDB, docEntries SAP → leak de infra. Log full al servidor;
      // mensaje generico en el summary.
      console.error('[triggerPlannerSync:invoices]', e);
      summary.errors.push({
        step: 'invoices',
        message: 'error al sincronizar facturas',
      });
    }
    try {
      summary.orders = await syncSapOrders(deps);
    } catch (e) {
      console.error('[triggerPlannerSync:orders]', e);
      summary.errors.push({
        step: 'orders',
        message: 'error al sincronizar ordenes de venta',
      });
    }
    try {
      summary.payments = await handleSyncSapPayments(deps);
    } catch (e) {
      console.error('[triggerPlannerSync:payments]', e);
      summary.errors.push({
        step: 'payments',
        message: 'error al sincronizar cobranzas',
      });
    }
    try {
      summary.closures = await syncSapQuotationClosures(deps);
    } catch (e) {
      console.error('[triggerPlannerSync:closures]', e);
      summary.errors.push({
        step: 'closures',
        message: 'error al sincronizar cierres de cotizacion',
      });
    }
    console.log('triggerPlannerSync summary', summary);
    return summary;
  }
);

/**
 * DEUDA-M1 R1-R4 (2026-11-19) — onWaitlistWriteValidate
 *
 * Trigger onDocumentWritten sobre `revision_waitlist/{waitlistId}`.
 * Defensa en profundidad complementaria a las rules de A1.2 (PR #1376).
 *
 * Observe-only: loguea violaciones a `operations_log.type=
 * 'sec_m1_waitlist_integrity_violation'` con detalle. NO revierte el write.
 * Permite medir baseline + ajustar antes de activar hard-revert.
 *
 * 4 reglas validadas:
 * - R1: items[].asigRefs apuntan a pedidos del MISMO clientCardCode.
 * - R2: transición de stage monotónica (consumed→pending BLOQUEADO).
 * - R3: clientCardCode inmutable post-create.
 * - R4: ownerUid + ownerVendor + assignedVendorUid inmutables post-create
 *       (excepción: _backfill flag para scripts batch legítimos).
 *
 * Retry: false. Si falla el log, no bloquea el write (ya ocurrió).
 */
export const onWaitlistWriteValidate = onDocumentWritten(
  {
    region: REGION,
    document: 'revision_waitlist/{waitlistId}',
    retry: false,
    memory: '256MiB',
    timeoutSeconds: 30,
  },
  async (event) => {
    try {
      const waitlistId = event.params.waitlistId;
      const before = /** @type {any} */ (
        event.data?.before?.exists ? event.data.before.data() : null
      );
      const after = /** @type {any} */ (event.data?.after?.exists ? event.data.after.data() : null);
      await handleWaitlistValidate({
        before,
        after,
        waitlistId,
        fbDb: getFirestore(),
        log: (msg, extra) => console.log('[waitlist-validate]', msg, extra || {}),
        now: () => Date.now(),
      });
    } catch (e) {
      // Fail-open: el trigger NUNCA bloquea el write (ya ocurrió).
      console.error('[waitlist-validate] unexpected error (swallowed)', e);
    }
  }
);

/**
 * Aviso por mail cuando un vendedor externo carga un pedido en Lista de espera.
 * Lógica y motivo en core/notify-waitlist-created-core.js. El workflow
 * notify-waitlist.yml queda como respaldo y no repite lo ya avisado.
 *
 * Timeout 180s: hasta 45s esperando el Excel más 3 intentos de envío.
 */
export const onWaitlistCreatedNotify = onDocumentCreated(
  {
    region: REGION,
    document: 'revision_waitlist/{waitlistId}',
    retry: false,
    memory: '256MiB',
    timeoutSeconds: 180,
    secrets: [GMAIL_APP_PASSWORD],
  },
  async (event) => {
    const waitlistId = event.params.waitlistId;
    const gmailUser = 'bot.shimano.pesca@gmail.com';
    try {
      const r = await notifyWaitlistCreated(waitlistId, {
        db: getFirestore(),
        gerente: 'pablo.gonzalez@shimano.com.ar',
        enviar: (mail) =>
          nodemailer
            .createTransport({
              service: 'gmail',
              auth: { user: gmailUser, pass: GMAIL_APP_PASSWORD.value() },
              connectionTimeout: 10_000,
              greetingTimeout: 10_000,
              socketTimeout: 15_000,
            })
            .sendMail({ from: gmailUser, ...mail, to: mail.to.join(', ') }),
        bajarExcel: async (ruta) => (await getStorage().bucket().file(ruta).download())[0],
        sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)),
        now: () => Date.now(),
        serverTimestamp: () => FieldValue.serverTimestamp(),
        log: (msg, extra) => console.log(msg, extra || {}),
      });
      if (r.result === 'fallo_envio') {
        console.error('[notify-waitlist] sin enviar, queda para el respaldo', { waitlistId });
      }
    } catch (e) {
      console.error('[notify-waitlist] error', { waitlistId, code: e?.code || e?.name });
    }
  }
);

/**
 * v1058 (2026-09-24): onPedidoCreatedCleanupWaitlist — trigger onCreate en
 * `pedidos/{pedidoId}` que, si el pedido trae `waitlistOrigenId`, marca el
 * doc `revision_waitlist/{waitlistOrigenId}` como consumido de forma atomica.
 *
 * Reemplaza el path fragil client-side (`_pendingWaitlistDelete` en memoria del
 * browser) que dependia de que la variable global sobreviviera reload/close del
 * tab entre "Pasar a Pendientes" y el confirm final.
 *
 * Incidente que motivo el fix (2026-09-24): ANA LORENA FUENTES ORDEN 228 quedo
 * en Lista de Espera Y en Confirmados simultaneamente. El path old client-side
 * fallo silenciosamente en un intento de Pablo — el pedido llego a `pedidos`
 * pero el `stage='consumed'` update del waitlist nunca ocurrio (`stage: None`,
 * `consumedByPedidoId: None`).
 *
 * Idempotencia:
 * - Si el waitlist ya tiene `stage='consumed'`, no hace nada.
 * - Si el waitlist no existe (ya borrado), log info y no throw.
 * - Si el pedido no trae `waitlistOrigenId`, no hace nada (pedido cargado
 *   directo desde Crear Pedido, no desde waitlist).
 *
 * Retry: false. Un waitlist quedandose huerfano es peor que un re-trigger —
 * si algo falla el path old client-side todavia intenta como fallback, o el
 * script `_cleanup_orphan_waitlist_XXX.py` limpia manualmente.
 */
export const onPedidoCreatedCleanupWaitlist = onDocumentCreated(
  {
    region: REGION,
    document: 'pedidos/{pedidoId}',
    retry: false,
    memory: '256MiB',
    timeoutSeconds: 30,
  },
  async (event) => {
    const data = event.data?.data() || null;
    if (!data) return;
    const waitlistId = data.waitlistOrigenId;
    if (!waitlistId || typeof waitlistId !== 'string') return;
    const pedidoId = event.params.pedidoId;
    const db = getFirestore();
    const wRef = db.collection('revision_waitlist').doc(waitlistId);
    try {
      const snap = await wRef.get();
      if (!snap.exists) {
        console.log('[cleanup-waitlist] waitlist no existe (ya borrado?)', {
          pedidoId,
          waitlistId,
        });
        return;
      }
      const wData = snap.data() || {};
      if (wData.stage === 'consumed') {
        console.log('[cleanup-waitlist] ya consumed, no-op', { pedidoId, waitlistId });
        return;
      }
      await wRef.update({
        stage: 'consumed',
        consumedByPedidoId: pedidoId,
        consumedAt: FieldValue.serverTimestamp(),
        consumedByTrigger: 'onPedidoCreatedCleanupWaitlist',
        updatedAt: FieldValue.serverTimestamp(),
      });
      console.log('[cleanup-waitlist] marked consumed', { pedidoId, waitlistId });
    } catch (e) {
      // Fail-close silencioso — un error aca no debe bloquear el flujo de creacion
      // de pedidos. El path old client-side + script manual son fallbacks.
      console.error('[cleanup-waitlist] error (no-throw)', {
        pedidoId,
        waitlistId,
        err: e && /** @type {any} */ (e).message ? /** @type {any} */ (e).message : String(e),
      });
    }
  }
);

/**
 * v1116 (2026-09-30): triggerRendicionesEmailManual — dispara el workflow
 * `send-rendiciones-email.yml` de GitHub Actions manualmente desde el
 * frontend (modal Rendiciones -> boton Disparador Manual).
 *
 * Uso tipico: Mariano necesita forzar el envio de rendiciones aprobadas
 * sin esperar el cron Lun/Mie 8 UTC.
 *
 * Auth: admin/gerente/Mariano-only.
 *
 * Requiere Secret GITHUB_DISPATCH_TOKEN (PAT fine-grained con
 * Actions:Write en app-vendedores repo).
 */
export const triggerRendicionesEmailManual = onCall(
  {
    region: REGION,
    cors: true,
    secrets: [GITHUB_DISPATCH_TOKEN],
    timeoutSeconds: 30,
    memory: '256MiB',
  },
  async (request) => {
    const db = getFirestore();
    const getUserRole = async (/** @type {string} */ uid) => {
      const doc = await db.collection('roles').doc(uid).get();
      return doc.exists ? doc.data()?.role || '' : '';
    };
    // v1174 (audit 2026-10-07, Security H-03): rate limit por caller.
    // 5/hr es suficiente para uso real (max 1-2 veces por semana) y corta
    // spam de GitHub Actions dispatch + email send a equipo.
    if (request.auth) {
      const _rlRe = await checkAndIncrementRateLimit(
        { fbDb: db, log: (m, e) => console.log(m, e || {}) },
        request.auth.uid,
        'triggerRendicionesEmailManual',
        RATE_LIMITS.triggerRendicionesEmailManual.threshold,
        RATE_LIMITS.triggerRendicionesEmailManual.windowMs
      );
      if (!_rlRe.allowed) {
        throw new HttpsError(
          'resource-exhausted',
          `triggerRendicionesEmailManual rate limit alcanzado (${_rlRe.threshold}/hr). Reset: ${_rlRe.resetAt}`
        );
      }
    }
    try {
      const r = await handleTriggerRendicionesEmailManual(
        request.data || {},
        request.auth || null,
        {
          fetch: /** @type {any} */ (globalThis.fetch),
          getUserRole,
          githubToken: GITHUB_DISPATCH_TOKEN.value(),
          log: (msg, extra) => console.log(msg, extra || {}),
        }
      );
      return r;
    } catch (e) {
      // SEC-M5 (HARDENING5 B2, 2026-11-19): el handler puede fallar con
      // errores de un servicio externo cuyo message puede incluir datos
      // internos. Whitelist de codes canónicos; mensaje genérico
      // ES al cliente.
      console.error('[triggerRendicionesEmailManual:general]', e);
      const err = /** @type {any} */ (e);
      if (err instanceof HttpsError) throw err;
      const SAFE_CODES = new Set([
        'unauthenticated',
        'permission-denied',
        'invalid-argument',
        'failed-precondition',
        'resource-exhausted',
        'deadline-exceeded',
        'unavailable',
      ]);
      if (err && err.code && SAFE_CODES.has(String(err.code)) && typeof err.message === 'string') {
        throw new HttpsError(err.code, err.message);
      }
      throw new HttpsError(
        'internal',
        'error al disparar el envio de rendiciones, avisale a Mariano'
      );
    }
  }
);

// ============================================================
// generateVentasReportCF (2026-10-09)
// ============================================================
// Reporte mensual "VENTAS x ARTICULO x CLIENTE/VENDEDOR" para Pablo (admin).
// Lee BQ v_ventas_lineas + v_sap_items_enriched + Firestore client_master +
// sap_vendors, genera xlsx con 4 hojas via exceljs, devuelve bytes base64.
// Admin/gerente only. Timeout 540s (puede tardar 30-60s con BQ).
export const generateVentasReportCF = onCall(
  {
    region: REGION,
    memory: '1GiB',
    timeoutSeconds: 540,
    enforceAppCheck: false,
  },
  async (request) => {
    const auth = request.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    const db = getFirestore();
    const roleSnap = await db.doc('roles/' + auth.uid).get();
    const role = roleSnap.exists ? (roleSnap.data() || {}).role : '';
    if (role !== 'admin' && role !== 'gerente') {
      throw new HttpsError('permission-denied', 'solo admin/gerente');
    }
    // SEC-M12 (2026-11-19): rate limiting generateVentasReportCF — 1GiB
    // memory + BQ scan completo del mes. Preset windowMs=24h evita abuso.
    const _rlReport = await checkAndIncrementRateLimit(
      { fbDb: db, log: (m, extra) => console.log(m, extra || {}) },
      auth.uid,
      'generateVentasReportCF',
      RATE_LIMITS.generateVentasReportCF.threshold,
      RATE_LIMITS.generateVentasReportCF.windowMs
    );
    if (!_rlReport.allowed) {
      throw new HttpsError(
        'resource-exhausted',
        `Rate limit alcanzado (${_rlReport.count}/${_rlReport.threshold}). Reintentá después de ${_rlReport.resetAt}.`,
        { resetAt: _rlReport.resetAt, threshold: _rlReport.threshold }
      );
    }
    const year = Number(request.data && request.data.year);
    const month = Number(request.data && request.data.month);
    if (!Number.isInteger(year) || year < 2024 || year > 2030) {
      throw new HttpsError('invalid-argument', 'year invalido');
    }
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new HttpsError('invalid-argument', 'month invalido');
    }

    // Lazy imports (pesados, no cargar al init de todas las CFs).
    const { BigQuery } = await import('@google-cloud/bigquery');
    const ExcelJS = (await import('exceljs')).default;
    const { buildReportBuffer } = await import('./core/ventas-report-core.js');

    console.log('[generateVentasReportCF] start', { year, month, uid: auth.uid, role });

    const bq = new BigQuery({
      projectId: 'app-vendedores-shimano',
      location: 'southamerica-east1',
    });

    // Fetch ventas (agrupadas).
    // v1245 (2026-10-13): filtrar SOLO PESCA.
    // v1252 (2026-10-13): agregar MAX(doc_date) para ULTIMA_FECHA en ws3.
    const ventasSql = `
      SELECT
        sales_person_code AS slp_code,
        card_code,
        card_name,
        item_code,
        item_name_catalogo AS item_name,
        familia,
        subfamilia,
        SUM(cantidad) AS qty,
        ROUND(SUM(importe_linea_ars), 2) AS importe_ars,
        COUNT(DISTINCT doc_entry) AS docs,
        FORMAT_DATE('%Y-%m-%d', MAX(doc_date)) AS doc_date
      FROM \`app-vendedores-shimano.shimano_app.v_ventas_lineas\`
      WHERE anio = @year AND mes = @month AND item_code IS NOT NULL
        AND item_code IN (
          SELECT item_code FROM \`app-vendedores-shimano.shimano_app.sap_items_raw\`
          WHERE item_code IS NOT NULL
        )
      GROUP BY slp_code, card_code, card_name, item_code, item_name, familia, subfamilia
      ORDER BY slp_code, card_name, item_code
    `;
    const [ventasRows] = await bq.query({
      query: ventasSql,
      params: { year, month },
      types: { year: 'INT64', month: 'INT64' },
      location: 'southamerica-east1',
    });
    console.log('[generateVentasReportCF] ventas:', ventasRows.length);

    // v1237: ampliar master a UNION pesca + bike (v_sap_items_enriched solo
    // tenia 332/1717 items vendidos). v1245 (2026-10-13): quitar UNION bike,
    // solo pesca. Mariano: "solo quiero pesca, nada mas" en este export.
    const itemsSql = `
      SELECT item_code, item_name,
             COALESCE(fam, cat, 'PESCA (sin familia)') AS familia,
             COALESCE(sub, cat, 'PESCA (sin subfamilia)') AS subfamilia
      FROM \`app-vendedores-shimano.shimano_app.sap_items_raw\`
      WHERE item_code IS NOT NULL
    `;
    const [itemsRows] = await bq.query({ query: itemsSql, location: 'southamerica-east1' });
    console.log('[generateVentasReportCF] items:', itemsRows.length);

    // Fetch client_master.
    const clientSnap = await db.collection('client_master').get();
    const clients = clientSnap.docs.map(
      /** @param {any} d */ (d) => {
        const data = d.data() || {};
        return {
          cardCode: String(data.sapCardCode || '').trim(),
          clientName: String(data.clientName || '').trim(),
          vendor: String(data.vendor || '').trim(),
          provincia: String(data.provincia || '').trim(),
          localidad: String(data.localidad || '').trim(),
        };
      }
    );
    console.log('[generateVentasReportCF] clients:', clients.length);

    // Fetch sap_vendors.
    const vendSnap = await db.collection('sap_vendors').get();
    const vendors = vendSnap.docs
      .map(
        /** @param {any} d */ (d) => {
          const data = d.data() || {};
          const key = String(data.vendorKey || '').trim();
          if (!key) return null;
          return {
            vendorKey: key,
            slpCode: data.slpCode,
            slpName: String(data.slpName || '').trim(),
            zone: String(data.zone || '').trim(),
          };
        }
      )
      .filter(/** @param {any} x */ (x) => x !== null);
    console.log('[generateVentasReportCF] vendors:', vendors.length);

    // Fetch visitas del mes (via campo fecha YYYY-MM-DD).
    const monthStr = String(month).padStart(2, '0');
    const startStr = `${year}-${monthStr}-01`;
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;
    const endStr = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;
    const visitSnap = await db
      .collection('visits')
      .where('fecha', '>=', startStr)
      .where('fecha', '<', endStr)
      .get();
    const visits = visitSnap.docs.map(
      /** @param {any} d */ (d) => {
        const data = d.data() || {};
        return {
          tienda: String(data.tienda || '').trim(),
          vendor: String(data.vendor || '').trim(),
          fecha: String(data.fecha || '').trim(),
          provincia: String(data.provincia || '').trim(),
          localidad: String(data.localidad || '').trim(),
          formaContacto: String(data.formaContacto || '').trim(),
          interactionType: String(data.interactionType || '').trim(),
          tipo: String(data.tipo || '').trim(),
        };
      }
    );
    console.log('[generateVentasReportCF] visits:', visits.length);

    // v1252 (2026-10-13): query extra para columna ULTIMA_COMPRA en ws4
    // ("Clientes sin compra"). Trae la ultima fecha historica por cliente,
    // sin filtro de mes. Filtra solo PESCA (consistente con query ventas).
    const ultimaCompraSql = `
      SELECT card_code, FORMAT_DATE('%Y-%m-%d', MAX(doc_date)) AS ultima_compra
      FROM \`app-vendedores-shimano.shimano_app.v_ventas_lineas\`
      WHERE card_code IS NOT NULL AND doc_date IS NOT NULL
        AND item_code IN (
          SELECT item_code FROM \`app-vendedores-shimano.shimano_app.sap_items_raw\`
          WHERE item_code IS NOT NULL
        )
      GROUP BY card_code
    `;
    const [ultimaCompraRows] = await bq.query({
      query: ultimaCompraSql,
      location: 'southamerica-east1',
    });
    console.log('[generateVentasReportCF] ultimaCompraPorCliente:', ultimaCompraRows.length);

    const buffer = await buildReportBuffer({
      ventas: ventasRows,
      items: itemsRows,
      clients,
      vendors,
      visits,
      ultimaCompraPorCliente: ultimaCompraRows,
      makeWorkbook: () => new ExcelJS.Workbook(),
    });
    const bytesBase64 = Buffer.from(buffer).toString('base64');
    const filename = `ventas_x_articulo_cliente_${year}-${String(month).padStart(2, '0')}.xlsx`;
    console.log('[generateVentasReportCF] OK', {
      filename,
      kb: Math.round(bytesBase64.length / 1024),
    });
    return {
      ok: true,
      filename,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytesBase64,
      stats: {
        ventas: ventasRows.length,
        items: itemsRows.length,
        clients: clients.length,
        vendors: vendors.length,
        visits: visits.length,
      },
    };
  }
);

// v1350: Buyer-cliente — pre-computo nocturno de stats de compra por cardCode.
// Lee BQ v_ventas_lineas ultimos 24m, agrega en 4 ventanas (3/6/12/24m),
// escribe Firestore client_buyer_stats/{cardCode}.
// Diseño: docs/superpowers/specs/2026-10-16-buyer-cliente-design.md
/** @param {string | null | undefined} familia */
function _buyerDeriveCategoria(familia) {
  const fam = String(familia || '').toLowerCase();
  if (fam.includes('baitcasting') && fam.includes('low profile')) return 'REELS';
  if (
    fam.includes('casting') ||
    fam.includes('spinning') ||
    fam.includes('surf') ||
    fam.includes('jigging') ||
    fam.includes('multi') ||
    fam.includes('shoresurf') ||
    fam.includes('inshore') ||
    fam.includes('boat') ||
    fam.includes('travel') ||
    fam.includes('telescop')
  ) {
    return 'CAÑAS';
  }
  if (fam.includes('rotativo') || fam.includes('reel')) return 'REELS';
  if (fam.includes('kairiki') || fam.includes('power pro') || fam.includes('powerpro'))
    return 'LÍNEAS';
  return (familia || 'OTRO').toUpperCase();
}

/** @param {import('@google-cloud/bigquery').BigQuery} bq */
async function _buyerFetchVentasRows(bq) {
  const sql = `
    SELECT
      card_code, card_name, item_code, descripcion_linea,
      cantidad, importe_linea_ars, doc_entry, doc_kind,
      FORMAT_DATE('%Y-%m-%d', DATE(fecha_contable)) AS fecha,
      familia, subfamilia
    FROM \`app-vendedores-shimano.shimano_app.v_ventas_lineas\`
    WHERE fecha_contable >= DATE_SUB(CURRENT_DATE('America/Argentina/Buenos_Aires'), INTERVAL 24 MONTH)
      AND card_code IS NOT NULL AND card_code != ''
  `;
  const [rows] = await bq.query({ query: sql, location: 'southamerica-east1' });
  for (const r of rows) {
    r.cantidad = Number(r.cantidad) || 0;
    r.importe_linea_ars = Number(r.importe_linea_ars) || 0;
    r.doc_entry = Number(r.doc_entry);
    r.categoria = _buyerDeriveCategoria(r.familia);
  }
  return rows;
}

/**
 * @param {import('firebase-admin/firestore').Firestore} db
 * @param {string[]} cardCodes
 */
async function _buyerEnrichLocationFromClientMaster(db, cardCodes) {
  const CHUNK = 30;
  const locByCard = new Map();
  for (let i = 0; i < cardCodes.length; i += CHUNK) {
    const chunk = cardCodes.slice(i, i + CHUNK);
    const docs = await Promise.all(
      chunk.map((cc) =>
        db
          .collection('client_master')
          .doc(cc)
          .get()
          .catch(() => null)
      )
    );
    for (let j = 0; j < docs.length; j++) {
      const d = docs[j];
      if (d && d.exists) {
        const data = d.data() || {};
        locByCard.set(chunk[j], {
          provincia: data.provincia || null,
          localidad: data.localidad || null,
          direccion: data.address || data.direccion || null,
        });
      }
    }
  }
  return locByCard;
}

/**
 * @param {import('firebase-admin/firestore').Firestore} db
 * @param {Map<string, any>} statsMap
 * @param {Map<string, any>} locByCard
 */
async function _buyerWriteStatsFirestore(db, statsMap, locByCard) {
  const col = db.collection('client_buyer_stats');
  const docs = Array.from(statsMap.values()).map((d) => {
    const loc = locByCard.get(d.cardCode) || {};
    return Object.assign({}, d, {
      provincia: loc.provincia || null,
      localidad: loc.localidad || null,
      direccion: loc.direccion || null,
      computedAt: FieldValue.serverTimestamp(),
    });
  });
  // v1351: BATCH reducido 400 -> 50 porque topSkus pasó de 25 a 200
  // y batches de 400 exceden 11MB limit (Firestore batch commit).
  const BATCH = 50;
  let written = 0;
  for (let i = 0; i < docs.length; i += BATCH) {
    const batch = db.batch();
    for (const doc of docs.slice(i, i + BATCH)) {
      batch.set(col.doc(doc.cardCode), doc, { merge: false });
    }
    await batch.commit();
    written += Math.min(BATCH, docs.length - i);
  }
  return written;
}

export const recomputeClientBuyerStats = onSchedule(
  {
    region: REGION,
    schedule: '0 3 * * *',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 1,
    memory: '1GiB',
    timeoutSeconds: 540,
  },
  conEstado('estadisticas', async () => {
    const startMs = Date.now();
    const db = getFirestore();
    const { BigQuery } = await import('@google-cloud/bigquery');
    const { aggregateVentasIntoBuyerStats } = await import('./core/buyer-stats-core.js');
    const bq = new BigQuery({
      projectId: 'app-vendedores-shimano',
      location: 'southamerica-east1',
    });

    let rows;
    try {
      rows = await _buyerFetchVentasRows(bq);
    } catch (e) {
      console.error('[recomputeClientBuyerStats] BQ query failed', e);
      await db
        .collection('client_buyer_stats')
        .doc('_meta_')
        .set(
          {
            lastRun: FieldValue.serverTimestamp(),
            error: String((e && e.message) || e),
            status: 'bq_error',
          },
          { merge: true }
        );
      throw e;
    }
    console.log('[recomputeClientBuyerStats] BQ rows:', rows.length);

    const statsMap = aggregateVentasIntoBuyerStats(rows, new Date());
    console.log('[recomputeClientBuyerStats] cards computed:', statsMap.size);

    const cardCodes = Array.from(statsMap.keys());
    const locByCard = await _buyerEnrichLocationFromClientMaster(db, cardCodes);
    const written = await _buyerWriteStatsFirestore(db, statsMap, locByCard);

    const durationMs = Date.now() - startMs;
    await db.collection('client_buyer_stats').doc('_meta_').set(
      {
        lastRun: FieldValue.serverTimestamp(),
        durationMs,
        cardsProcesados: statsMap.size,
        rowsBQ: rows.length,
        status: 'ok',
      },
      { merge: true }
    );

    console.log(
      '[recomputeClientBuyerStats] OK:',
      written,
      'docs in',
      Math.round(durationMs / 1000),
      's'
    );
    return { detalle: `${written} clientes` };
  })
);

/**
 * Pedidos recomendados: cálculo de cada noche, después de las tareas de las
 * 03:00 a 04:30. Solo lee ventas y stock; no escribe en SAP.
 */
export const calcularRecomendadosCF = onSchedule(
  {
    region: REGION,
    schedule: '0 5 * * *',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 1,
    maxInstances: 1,
    memory: '1GiB',
    timeoutSeconds: 540,
    secrets: [GEMINI_API_KEY],
  },
  conEstado('recomendados', async () => {
    const { BigQuery } = await import('@google-cloud/bigquery');
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const bq = new BigQuery({
      projectId: 'app-vendedores-shimano',
      location: 'southamerica-east1',
    });
    return correrRecomendados({
      db: getFirestore(),
      bq,
      // Reemplaza la partición del día: repetir la corrida no duplica filas.
      guardarHistorial: async (fecha, filas) => {
        const file = path.join(os.tmpdir(), `recomendados-${Date.now()}.ndjson`);
        await fs.writeFile(file, filas.map((f) => JSON.stringify(f)).join('\n'));
        try {
          await bq
            .dataset('shimano_app')
            .table(`recomendados_historial$${fecha.replace(/-/g, '')}`)
            .load(file, {
              sourceFormat: 'NEWLINE_DELIMITED_JSON',
              writeDisposition: 'WRITE_TRUNCATE',
              createDisposition: 'CREATE_IF_NEEDED',
              timePartitioning: { type: 'DAY', field: 'fecha' },
              // Una columna nueva del esquema se agrega sola a la tabla.
              schemaUpdateOptions: ['ALLOW_FIELD_ADDITION'],
              schema: { fields: ESQUEMA_HISTORIAL },
              location: 'southamerica-east1',
            });
        } finally {
          await fs.rm(file, { force: true });
        }
      },
      redactar: (lineas) =>
        pedirTexto({ fetch: globalThis.fetch, apiKey: GEMINI_API_KEY.value() }, lineas),
      log: (msg, extra) => console.log(msg, extra || {}),
    });
  })
);

/**
 * Físico del depósito 11 en este momento, o null si hay que usar la última foto.
 * @param {any} db
 * @param {string[]} skus
 */
async function _fisicoEnVivo(db, skus) {
  const [flag, cfg] = await Promise.all([
    db.doc('app_config/live_sl').get(),
    db.doc('app_config/sap_integration').get(),
  ]);
  const sl = (cfg.data() || {}).serviceLayer || {};
  if (!(flag.data() || {}).enabled || !sl.enabled || !sl.url || !sl.companyDB) return null;
  const sapConfig = {
    url: sl.url,
    companyDB: sl.companyDB,
    userName: sl.username || sl.userName,
    password: SAP_SL_PASSWORD.value(),
    fetch: globalThis.fetch,
  };
  /** @type {any} */
  let sesion = null;
  const r = await fetchStockLiveCore(
    {
      sapConfig,
      fbDb: db,
      acquireSlCookie: async () => {
        sesion = await acquireSession(sapConfig);
        return sesion.cookie;
      },
      releaseSlCookie: (_cookie, ok) => {
        if (sesion) releaseSession(sesion, ok);
      },
      log: (msg, extra) => console.log(msg, extra || {}),
    },
    { skus }
  );
  return r.ok && !r.snapshotFallback ? r.fisicoDep11 : null;
}

/**
 * Plan de demanda: la grilla de cada vendedor (ver, agregar, quitar, guardar
 * celda). La clave del vendedor se lee de roles/{uid}; nada va a SAP.
 */
export const planDemandaCF = onCall(
  { region: REGION, cors: true, enforceAppCheck: false, memory: '512MiB', timeoutSeconds: 60 },
  async (req) => {
    const auth = req.auth;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'login requerido');
    const db = getFirestore();
    const getUserRole = async (/** @type {string} */ uid) =>
      (await db.collection('roles').doc(uid).get()).data() || {};
    const rl = await checkAndIncrementRateLimit(
      { fbDb: db, log: (m, extra) => console.log(m, extra || {}) },
      auth.uid,
      'planDemandaCF',
      RATE_LIMITS.planDemandaCF.threshold,
      RATE_LIMITS.planDemandaCF.windowMs
    );
    if (!rl.allowed) throw new HttpsError('resource-exhausted', 'Demasiados cambios seguidos');
    try {
      return await consultarPlanDemanda({ db, getUserRole }, { auth, data: req.data || {} });
    } catch (e) {
      const code = /** @type {any} */ (e)?.code;
      if (
        ['unauthenticated', 'permission-denied', 'invalid-argument', 'not-found'].includes(code)
      ) {
        throw new HttpsError(code, /** @type {any} */ (e).message);
      }
      console.error('planDemandaCF unexpected error', e);
      throw new HttpsError('internal', 'plan de demanda fallo');
    }
  }
);

/** Plan de demanda: referencia del año anterior y stock libre, cada noche. */
export const calcularReferenciaPlanDemandaCF = onSchedule(
  {
    region: REGION,
    schedule: '30 4 * * *',
    timeZone: 'America/Argentina/Buenos_Aires',
    retryCount: 1,
    maxInstances: 1,
    memory: '1GiB',
    timeoutSeconds: 540,
  },
  conEstado('plan_demanda', async () => {
    const { BigQuery } = await import('@google-cloud/bigquery');
    return correrReferenciaPlan({
      db: getFirestore(),
      bq: new BigQuery({ projectId: 'app-vendedores-shimano', location: 'southamerica-east1' }),
      ahora: Date.now(),
    });
  })
);

/**
 * Pedidos recomendados para la pantalla: lista de la cartera y detalle de un
 * cliente. El rol y el alcance se leen acá; el navegador no elige vendedor.
 */
export const pedidosRecomendadosCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    memory: '512MiB',
    timeoutSeconds: 60,
    secrets: [SAP_SL_PASSWORD],
  },
  async (req) => {
    const auth = req.auth;
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'login requerido');
    const db = getFirestore();
    const getUserRole = async (/** @type {string} */ uid) => {
      const d = (await db.collection('roles').doc(uid).get()).data() || {};
      if (String(d.role || '').toLowerCase() !== 'interno') return d;
      const parejas = await db.collection('roles').where('internalPartnerUid', '==', uid).get();
      return {
        ...d,
        partnerVendors: parejas.docs.map((/** @type {any} */ x) => x.data().vendor),
      };
    };
    const rl = await checkAndIncrementRateLimit(
      { fbDb: db, log: (m, extra) => console.log(m, extra || {}) },
      auth.uid,
      'pedidosRecomendadosCF',
      RATE_LIMITS.pedidosRecomendadosCF.threshold,
      RATE_LIMITS.pedidosRecomendadosCF.windowMs
    );
    if (!rl.allowed) throw new HttpsError('resource-exhausted', 'Demasiadas consultas seguidas');
    try {
      return await consultarRecomendados(
        {
          db,
          getUserRole,
          stockEnVivo: (skus) => _fisicoEnVivo(db, skus),
          facturadoDelMes: (mes) =>
            pedidosDelMesCore(
              {
                runQuery: async (q) => {
                  const { BigQuery } = await import('@google-cloud/bigquery');
                  const bq = new BigQuery({ projectId: 'app-vendedores-shimano' });
                  return (await bq.query({ ...q, location: 'southamerica-east1' }))[0];
                },
                getUserRole,
                cache: _pedidosDelMesCache,
              },
              { auth, data: mes }
            ),
          log: (msg, extra) => console.log(msg, extra || {}),
        },
        { auth, data: req.data || {} }
      );
    } catch (e) {
      const code = /** @type {any} */ (e)?.code;
      if (
        ['unauthenticated', 'permission-denied', 'invalid-argument', 'not-found'].includes(code)
      ) {
        throw new HttpsError(code, /** @type {any} */ (e).message);
      }
      console.error('pedidosRecomendadosCF unexpected error', e);
      throw new HttpsError('internal', 'pedidos recomendados fallo');
    }
  }
);

// v1350: trigger manual (callable) — admin/gerente only. Util para el first compute
// y para refrescar sin esperar las 03:00.
export const triggerRecomputeClientBuyerStats = onCall(
  {
    region: REGION,
    memory: '1GiB',
    timeoutSeconds: 540,
  },
  async (request) => {
    const auth = request.auth;
    if (!auth) throw new HttpsError('unauthenticated', 'Login requerido');
    const db = getFirestore();
    const userDoc = await db.doc(`users/${auth.uid}`).get();
    const userData = userDoc.exists ? userDoc.data() || {} : {};
    const role = userData.role || '';
    if (role !== 'admin' && role !== 'gerente') {
      throw new HttpsError('permission-denied', 'Solo admin/gerente puede trigger manual');
    }

    const { BigQuery } = await import('@google-cloud/bigquery');
    const { aggregateVentasIntoBuyerStats } = await import('./core/buyer-stats-core.js');
    const bq = new BigQuery({
      projectId: 'app-vendedores-shimano',
      location: 'southamerica-east1',
    });

    const rows = await _buyerFetchVentasRows(bq);
    const statsMap = aggregateVentasIntoBuyerStats(rows, new Date());
    const cardCodes = Array.from(statsMap.keys());
    const locByCard = await _buyerEnrichLocationFromClientMaster(db, cardCodes);
    const written = await _buyerWriteStatsFirestore(db, statsMap, locByCard);
    await db
      .collection('client_buyer_stats')
      .doc('_meta_')
      .set(
        {
          lastRun: FieldValue.serverTimestamp(),
          cardsProcesados: statsMap.size,
          rowsBQ: rows.length,
          status: 'ok_manual',
          triggeredBy: auth.token.email || auth.uid,
        },
        { merge: true }
      );
    return { cards: statsMap.size, rows: rows.length, written };
  }
);

// =============================================================================
// E2 §stock-servidor-atomico (2026-10-23) — commitPedidoCF
// =============================================================================
// Decisión server-side atómica de "hay stock". Reemplaza las escrituras
// directas desde el cliente (23 call-sites de categoría A).
// Ver design doc docs/superpowers/specs/2026-10-23-stock-servidor-atomico.md
// =============================================================================
export const commitPedidoCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    // FRENTE C OOM fix (2026-11-24): bump 256→512MiB tras incidente del
    // 2026-11-24 10:50 UTC (revisión 00031-xof: "Memory limit of 256 MiB
    // exceeded with 273 MiB used"). Combinado con §O1 (lazy parse de
    // warehouseBreakdown) y §O2 (slim pedidos array) en commit-pedido-core.js
    // + la instrumentación `operations_log.type='commit_pedido_memory'`.
    // El bump solo no cierra la causa raíz; es red de seguridad.
    memory: '512MiB',
    timeoutSeconds: 60,
    // §63 Fase 3 Capa 2 (v1445): necesita el secret para la live SL query
    // cuando el flag app_config/live_sl.enabled=true.
    secrets: [SAP_SL_PASSWORD],
  },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    const email = String(auth.token?.email || '').toLowerCase();
    const db = getFirestore();
    // SEC F1A-H1 (2026-11-24): la autorizacion es el rol leido en el
    // servidor, no el dominio del email (antes pasaba cualquier @gmail.com
    // sin rol). Usuarios gmail.com con rol aprobado (PACHI) entran por rol.
    // Auditoría 2026-11-25: el rol leído en el servidor viaja en deps (nunca
    // en el payload) para el alcance del vendedor interno dentro del core.
    const callerRole = await _requireApprovedRole(db, auth, 'commit_pedido');
    const data = req.data || {};
    // Payload shape validado dentro del core. Inyectamos owner info del request.
    const payload = {
      ...data,
      ownerUid: auth.uid,
      ownerEmail: email,
    };

    // §63 Fase 3 Capa 2 (v1445): lee flag `app_config/live_sl.enabled`.
    // Si true, arma `deps.fetchStockLive` que invoca `fetchStockLiveCore`
    // sin pasar por otra callable (menos latencia + atomicidad). Flag=false:
    // undefined → core cae al snapshot (comportamiento histórico).
    /** @type {any} */
    let fetchStockLiveFn;
    try {
      const flagSnap = await db.doc('app_config/live_sl').get();
      const flagData = flagSnap.exists ? flagSnap.data() || {} : {};
      if (flagData.enabled) {
        const sapCfgSnap = await db.doc('app_config/sap_integration').get();
        const sapCfg = sapCfgSnap.data() || {};
        const sl = sapCfg.serviceLayer || {};
        if (sl.enabled && sl.url && sl.companyDB) {
          const sapConfig = {
            url: sl.url,
            companyDB: sl.companyDB,
            userName: sl.username || sl.userName,
            password: SAP_SL_PASSWORD.value(),
            fetch: globalThis.fetch,
          };
          fetchStockLiveFn = async (/** @type {any} */ params) => {
            /** @type {any} */
            let session = null;
            return fetchStockLiveCore(
              {
                sapConfig,
                fbDb: db,
                acquireSlCookie: async () => {
                  session = await acquireSession(sapConfig);
                  return session.cookie;
                },
                releaseSlCookie: (_c, ok) => {
                  if (session) releaseSession(session, ok);
                },
                log: (msg, extra) => console.log('[commit live_sl]', msg, extra || {}),
                now: () => Date.now(),
              },
              params
            );
          };
        }
      }
    } catch (eFlag) {
      // Flag read fallo → cae al snapshot. No bloquea.
      console.warn('commitPedidoCF flag live_sl read fallo', (eFlag && eFlag.message) || eFlag);
    }

    try {
      const r = await commitPedidoCore(
        {
          fbDb: db,
          log: (msg, extra) => console.log(msg, extra || {}),
          reportError: (err, ctx) => console.error('commitPedidoCore error', err, ctx || {}),
          FieldValue,
          fetchStockLive: fetchStockLiveFn,
          callerRole: String(callerRole || '').toLowerCase(),
          callerUid: auth.uid,
          getRoleDoc: makeGetRoleDoc(db),
        },
        payload
      );
      // Si el core devuelve ok:false, retornarlo como data (no throw).
      // El cliente lo interpreta por `errorCode`.
      return r;
    } catch (e) {
      // Error inesperado (no de negocio). Log + throw. SEC-M5: el mensaje al
      // cliente es genérico; el detalle queda en Cloud Logging y operations_log.
      // Incidente Fase 2 (2026-11-24, observabilidad): antes del throw,
      // persistimos a operations_log con context operacional (sin PII, sin
      // stack trace). Esto permite correlacionar INTERNAL con timestamp,
      // user, cardCode, revisionName — y cross-check con gcloud logging
      // (stack trace sigue sólo en console.error → Cloud Logging, no en
      // Firestore).
      try {
        /** @type {any} */
        const _err = e || {};
        await db.collection('operations_log').add({
          type: 'commit_pedido_rejected',
          errorCode: 'INTERNAL',
          userId: (auth && auth.uid) || null,
          userEmail: email || null,
          cardCode: (data && data.cardCode) || null,
          draftId: (data && data.draftId) || null,
          origen: (data && data.origen) || null,
          clientVersion: (data && data.clientVersion) || null,
          waitlistOrigenId: (data && data.waitlistOrigenId) || null,
          // Sólo message (no stack trace; no logeamos paths internos).
          errMessage: String(_err.message || '').slice(0, 2000),
          errName: String(_err.name || ''),
          errCode: _err.code || null,
          // Contexto Cloud Run — crítico para debuggear OOM / cold start.
          revisionName: process.env.K_REVISION || null,
          memoryLimit: process.env.FUNCTION_MEMORY_MB || null,
          timestamp: new Date(),
        });
      } catch (_logErr) {
        // Fire-and-forget: si el log falla también, warn + seguir con throw.
        console.warn(
          'operations_log write failed for INTERNAL',
          (_logErr && _logErr.message) || _logErr
        );
      }
      console.error('[commitPedidoCF:general]', e);
      throw new HttpsError('internal', 'error inesperado, reintenta en unos segundos');
    }
  }
);

// =============================================================================
// E10 §stock-servidor-atomico (2026-10-23) — updatePedidoLinesCF
// =============================================================================
// Edit CF para líneas pre-envío (precio, qty, qtyOpen, notas). Reemplaza
// las escrituras directas a `pedidos.lines` que las rules van a bloquear
// en el cutover (E10 Fase 2). Guard pedido en SAP + whitelist strict.
// =============================================================================
export const updatePedidoLinesCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    memory: '256MiB',
    timeoutSeconds: 30,
  },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    const email = String(auth.token?.email || '').toLowerCase();
    const db = getFirestore();
    // SEC F1A-H7 (2026-11-24): rol aprobado obligatorio, leido server-side.
    // Antes: gate por dominio (incluia gmail.com) y lectura de rol
    // "non-fatal" (si fallaba seguia con rol vacio). Ahora falla cerrada.
    const role = await _requireApprovedRole(db, auth, 'update_pedido_lines');
    const data = req.data || {};
    try {
      const r = await updatePedidoLinesCore(
        { fbDb: db, log: (msg, extra) => console.log(msg, extra || {}) },
        data,
        { uid: auth.uid, email, role }
      );
      return r;
    } catch (e) {
      // SEC-M5 (HARDENING5 B2, 2026-11-19): el `.message` de errors
      // de Firestore tx puede filtrar docIds + colecciones. Log full
      // al servidor; mensaje genérico ES al cliente.
      console.error('[updatePedidoLinesCF:general]', e);
      throw new HttpsError('internal', 'error inesperado al guardar lineas');
    }
  }
);

// Planner: confirmar o descartar una orden de SAP cargada sin partir de la oferta.
export const resolvePlannerOrderCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    memory: '512MiB',
    timeoutSeconds: 60,
    secrets: [SAP_SL_PASSWORD],
  },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    const db = getFirestore();
    const role = await _requireApprovedRole(db, auth, 'resolve_planner_order');
    try {
      const sl =
        ((await db.doc('app_config/sap_integration').get()).data() || {}).serviceLayer || {};
      return await resolverSugerencia(
        {
          fetch: globalThis.fetch,
          sapConfig: {
            url: sl.url,
            companyDB: sl.companyDB,
            userName: sl.username || sl.userName,
            password: SAP_SL_PASSWORD.value(),
          },
          fbDb: db,
          log: (msg, extra) => console.warn(msg, extra || {}),
        },
        req.data || {},
        { uid: auth.uid, role }
      );
    } catch (e) {
      console.error('[resolvePlannerOrderCF]', e);
      throw new HttpsError('internal', 'error inesperado al vincular la orden');
    }
  }
);

// Backorder: +/- del vendedor y del interno sobre sus pedidos y clientes.
export const adjustBackorderCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    memory: '256MiB',
    timeoutSeconds: 30,
  },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    const email = String(auth.token?.email || '').toLowerCase();
    const db = getFirestore();
    const role = await _requireApprovedRole(db, auth, 'adjust_backorder');
    try {
      return await adjustBackorderCore({ fbDb: db }, req.data || {}, {
        uid: auth.uid,
        email,
        role,
      });
    } catch (e) {
      console.error('[adjustBackorderCF:general]', e);
      throw new HttpsError('internal', 'error inesperado al ajustar backorder');
    }
  }
);

// Guarda una carga en lista de espera con la decisión sobre el backorder repetido.
export const guardarCargaEsperaCF = onCall(
  {
    region: REGION,
    cors: true,
    enforceAppCheck: false,
    memory: '512MiB',
    timeoutSeconds: 60,
  },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) {
      throw new HttpsError('unauthenticated', 'login requerido');
    }
    const email = String(auth.token?.email || '').toLowerCase();
    const db = getFirestore();
    const role = await _requireApprovedRole(db, auth, 'guardar_carga_espera');
    try {
      return await guardarCargaEsperaCore({ fbDb: db }, req.data || {}, {
        uid: auth.uid,
        email,
        role,
      });
    } catch (e) {
      console.error('[guardarCargaEsperaCF:general]', e);
      throw new HttpsError('internal', 'error inesperado al guardar en lista de espera');
    }
  }
);

// ============================================================
// S04b PR-A (2026-11-04) — Gates de credenciales server-side.
// ------------------------------------------------------------
// Estas Cloud Functions mueven la verificacion de password/TOTP desde el
// cliente (que hoy lee los secretos de /roles) hacia el servidor, usando
// /auth_secrets como fuente de verdad (coleccion cerrada a clientes).
//
// IMPORTANTE (PR-A): el frontend TODAVIA NO invoca estas funciones. Quedan
// desplegadas pero inertes -> cero cambio de comportamiento productivo. El
// cutover de frontend, el freeze de /roles por reglas y la migracion van en
// PRs posteriores.
//
// App Check: enforceAppCheck=false en PR-A, por consistencia con el resto de
// las CFs (ver §22/§23: el enforcement se habilita gradualmente, una CF a la
// vez, nunca las criticas en simultaneo, por el precedente de ~66h de
// propagacion). App Check NO es autenticacion: la identidad sale SIEMPRE de
// request.auth.uid; App Check solo ataria la app cliente. Su habilitacion es
// una etapa posterior documentada.
//
// Fail-closed: ante error transitorio (TransientAuthError) se lanza
// 'unavailable' (reintentable); nunca se devuelve ok:true por fallback.
//
// scrypt: asincrono (no bloquea event loop); memory 512MiB + concurrency 1 en
// las CFs de password para acotar el pico de memoria (~32-64 MiB por op).
// Parametros definitivos SUJETOS A BENCHMARK.
// ============================================================

/**
 * Promisify de crypto.scrypt con los opts (incluye maxmem).
 * @param {string} password
 * @param {string|Buffer} salt
 * @param {number} keylen
 * @param {object} opts
 * @returns {Promise<Buffer>}
 */
function _scryptAsync(password, salt, keylen, opts) {
  return new Promise((resolve, reject) => {
    _scryptCb(password, salt, keylen, opts, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

/**
 * HOTP(step) -> codigo TOTP de 6 digitos (HMAC-SHA1). Usa base32Decode
 * estricto del core (M5).
 * @param {string} secretBase32
 * @param {number} step
 * @returns {string}
 */
function _totpCodeAt(secretBase32, step) {
  const key = base32Decode(secretBase32);
  const buf = Buffer.alloc(8);
  // step como entero de 64 bits big-endian (hi suele ser 0 en la practica).
  buf.writeUInt32BE(Math.floor(step / 0x100000000), 0);
  buf.writeUInt32BE(step >>> 0, 4);
  const hmac = createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1000000).padStart(6, '0');
}

/**
 * Construye los deps inyectables del core con las primitivas reales.
 * @param {any} db  Firestore Admin instance
 */
function _buildAuthSecretsDeps(db) {
  return {
    fbDb: db,
    now: () => new Date(),
    log: (/** @type {string} */ msg, /** @type {any} */ extra) => console.log(msg, extra || {}),
    scryptAsync: _scryptAsync,
    sha256Hex: async (/** @type {string} */ str) =>
      createHash('sha256').update(String(str)).digest('hex'),
    randomBytesHex: (/** @type {number} */ n) => randomBytes(n).toString('hex'),
    timingSafeEqualHex: (/** @type {string} */ aHex, /** @type {string} */ bHex) => {
      try {
        const a = Buffer.from(String(aHex), 'hex');
        const b = Buffer.from(String(bHex), 'hex');
        if (a.length !== b.length || a.length === 0) return false;
        return timingSafeEqual(a, b);
      } catch (_e) {
        return false;
      }
    },
    totpCodeAt: _totpCodeAt,
  };
}

/**
 * SEC F1A (2026-11-24): exige rol aprobado (vendedor/interno/gerente/admin)
 * leido server-side de roles/{uid}. Rechazo -> HttpsError permission-denied
 * con details.errorCode='ROLE_REQUIRED' + registro en operations_log
 * (lo hace authorizeCaller con await). Falla cerrada si la lectura falla:
 * en ese caso sale 'unavailable' con details.errorCode='ROLE_CHECK_UNAVAILABLE'
 * (reintentable).
 * @param {any} db
 * @param {{uid: string, token?: any}} auth
 * @param {string} via  prefijo del type en operations_log (`<via>_rejected`).
 * @param {{extraAllowedUids?: ReadonlyArray<string>}} [opts]
 * @returns {Promise<string>} rol normalizado del caller.
 */
async function _requireApprovedRole(db, auth, via, opts = {}) {
  const r = await authorizeCaller({
    fbDb: db,
    uid: auth.uid,
    email: String(auth.token?.email || '').toLowerCase(),
    via,
    extraAllowedUids: opts.extraAllowedUids,
    log: (msg, extra) => console.warn(msg, extra || {}),
  });
  if (!r.ok) {
    console.warn(`${via} rechazado por rol`, { uid: auth.uid, reason: r.reason, role: r.role });
    throw new HttpsError(/** @type {any} */ (r.code), r.message, {
      errorCode: r.errorCode || 'ROLE_REQUIRED',
      reason: r.reason,
    });
  }
  return r.role;
}

/**
 * Lee el rol de un uid server-side (fuente de verdad roles/{uid}).
 * @param {any} db
 * @param {string} uid
 * @returns {Promise<string|null>}
 */
async function _readRole(db, uid) {
  try {
    const snap = await db.collection('roles').doc(uid).get();
    return String((snap.data() || {}).role || '').toLowerCase() || null;
  } catch (_e) {
    return null;
  }
}

/**
 * H1 (S04b): exige reautenticacion Google reciente para operaciones self sobre
 * secretos (setPasswordGate self). Valida SOLO claims del token verificado por
 * Firebase (nunca booleanos del frontend):
 *  - request.auth presente.
 *  - auth_time entero valido (segundos epoch).
 *  - no futuro (sin tolerancia de skew: 0 <= now - auth_time).
 *  - firebase.sign_in_provider === 'google.com'.
 *  - antiguedad <= 300s (inclusive en 300).
 * Falla -> HttpsError('failed-precondition') sin exponer el token/claims.
 * @param {any} auth  req.auth del onCall
 * @param {number} nowSec  Math.floor(Date.now()/1000)
 */
function _assertRecentGoogleReauth(auth, nowSec) {
  // Logica pura + testeable en el core (checkRecentGoogleReauth); aca solo el
  // mapeo a HttpsError sin exponer el token ni los claims.
  const r = checkRecentGoogleReauth(auth && auth.token, nowSec);
  if (!r.ok) {
    throw new HttpsError(
      'failed-precondition',
      'reautenticá con Google para cambiar tu contraseña'
    );
  }
}

/**
 * D8 T65: motivo para operations_log. Solo valores de una allowlist de enums
 * (nunca datos del usuario ni del secreto). Desconocido -> 'other'.
 * @param {any} r
 */
function _authGateReasonForLog(r) {
  const ALLOWED = [
    'invalid',
    'no_secret',
    'no_password',
    'no_totp',
    'incomplete',
    'unknown_version',
    'empty',
    'format',
  ];
  const reason = r && typeof r.reason === 'string' ? r.reason : null;
  if (!reason) return null;
  return ALLOWED.includes(reason) ? reason : 'other';
}

/**
 * Log de evento de auth-gate a operations_log, SIN secretos. Best-effort.
 * @param {any} db
 * @param {Record<string, unknown>} entry
 */
async function _logAuthGate(db, entry) {
  try {
    await db
      .collection('operations_log')
      .add(Object.assign({ type: 'auth_gate', at: new Date().toISOString() }, entry));
  } catch (_e) {
    /* no-op */
  }
}

/**
 * verifyPasswordGate — SELF-OP. Verifica la password del propio usuario contra
 * /auth_secrets. uid SIEMPRE de request.auth.uid (nunca de params).
 */
export const verifyPasswordGate = onCall(
  { region: REGION, enforceAppCheck: false, memory: '512MiB', timeoutSeconds: 30, concurrency: 1 },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) throw new HttpsError('unauthenticated', 'login requerido');
    const uid = auth.uid; // SELF-OP: jamas se acepta targetUid del cliente.
    const db = getFirestore();
    const deps = _buildAuthSecretsDeps(db);
    // Rate-limit + lockout (fail-closed ante abuso).
    const rl = await checkAuthGateRateLimit(
      deps,
      uid,
      'verifyPasswordGate',
      RATE_LIMITS.verifyPasswordGate.threshold,
      RATE_LIMITS.verifyPasswordGate.windowMs
    );
    if (!rl.allowed) {
      await _logAuthGate(db, {
        op: 'verifyPasswordGate',
        uid,
        result: rl.locked ? 'locked' : 'rate_limited',
      });
      throw new HttpsError(
        'resource-exhausted',
        rl.locked ? 'bloqueado temporalmente' : 'demasiados intentos'
      );
    }
    try {
      const r = await verifyPasswordCore(deps, uid, String((req.data && req.data.password) || ''));
      // D8 T65: solo reason 'invalid' suma failStreak; no_secret/no_totp/
      // incomplete/etc. no se registran (ver classifyAuthGateResult).
      const rec = await recordAuthGateResult(deps, uid, 'verifyPasswordGate', r);
      await _logAuthGate(db, {
        op: 'verifyPasswordGate',
        uid,
        result:
          rec.outcome === 'success' ? 'ok' : rec.outcome === 'failure' ? 'fail' : 'not_counted',
        reason: _authGateReasonForLog(r),
      });
      return { ok: rec.outcome === 'success' }; // contrato público sin cambios; nunca hash/salt/reason al cliente
    } catch (e) {
      if (e instanceof TransientAuthError) {
        console.error('verifyPasswordGate transient', e.message);
        throw new HttpsError('unavailable', 'no se pudo verificar ahora, reintentá');
      }
      console.error('verifyPasswordGate unexpected', e);
      throw new HttpsError('internal', 'error inesperado');
    }
  }
);

/**
 * verifyTotpGate — SELF-OP. Verifica un codigo TOTP del propio usuario con
 * anti-replay atomico. uid SIEMPRE de request.auth.uid.
 */
export const verifyTotpGate = onCall(
  { region: REGION, enforceAppCheck: false, memory: '256MiB', timeoutSeconds: 30 },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) throw new HttpsError('unauthenticated', 'login requerido');
    const uid = auth.uid;
    const db = getFirestore();
    const deps = _buildAuthSecretsDeps(db);
    const rl = await checkAuthGateRateLimit(
      deps,
      uid,
      'verifyTotpGate',
      RATE_LIMITS.verifyTotpGate.threshold,
      RATE_LIMITS.verifyTotpGate.windowMs
    );
    if (!rl.allowed) {
      await _logAuthGate(db, {
        op: 'verifyTotpGate',
        uid,
        result: rl.locked ? 'locked' : 'rate_limited',
      });
      throw new HttpsError(
        'resource-exhausted',
        rl.locked ? 'bloqueado temporalmente' : 'demasiados intentos'
      );
    }
    try {
      const r = await verifyTotpCore(deps, uid, String((req.data && req.data.code) || ''));
      // D8 T65: solo reason 'invalid' suma failStreak; no_secret/no_totp/
      // incomplete/etc. no se registran (ver classifyAuthGateResult).
      const rec = await recordAuthGateResult(deps, uid, 'verifyTotpGate', r);
      await _logAuthGate(db, {
        op: 'verifyTotpGate',
        uid,
        result:
          rec.outcome === 'success' ? 'ok' : rec.outcome === 'failure' ? 'fail' : 'not_counted',
        reason: _authGateReasonForLog(r),
      });
      return { ok: rec.outcome === 'success' }; // contrato público sin cambios; nunca hash/salt/reason al cliente
    } catch (e) {
      if (e instanceof TransientAuthError) {
        console.error('verifyTotpGate transient', e.message);
        throw new HttpsError('unavailable', 'no se pudo verificar ahora, reintentá');
      }
      console.error('verifyTotpGate unexpected', e);
      throw new HttpsError('internal', 'error inesperado');
    }
  }
);

/**
 * authVerifyLoginCF — B2-A (2026-11-26). Verifica email+password+TOTP
 * completamente server-side. NUNCA devuelve passwordHash / passwordSalt /
 * totpSecret al browser.
 *
 * INPUT (req.data):
 *   { email: string, password: string, totpCode?: string }
 *
 * OUTPUT OK:
 *   { ok: true, uid: string, role: string }
 * OUTPUT FAIL:
 *   { ok: false, code: string, message: string, requiresTotp?: true }
 *
 * Errores transientes (TransientAuthError) -> HttpsError('unavailable', ...).
 * Nunca ok:true por fallback silencioso (fail-closed).
 */
export const authVerifyLoginCF = onCall(
  { region: REGION, enforceAppCheck: false, memory: '512MiB', timeoutSeconds: 30, concurrency: 2 },
  async (req) => {
    // No exige auth.uid — el caller todavia NO tiene un token Firebase Auth.
    // La verificacion de credenciales IS el login.
    const data = req.data || {};
    const db = getFirestore();
    const authSecretsDeps = _buildAuthSecretsDeps(db);
    // sha256EmailHash: usar la misma primitiva sha256Hex del deps pero
    // aplicada al email (el hash sirve como doc-id del rate-limit para que
    // el email nunca sea el id del documento en Firestore).
    const sha256EmailHash = async (/** @type {string} */ email) =>
      createHash('sha256').update(String(email)).digest('hex');
    const deps = Object.assign({}, authSecretsDeps, {
      fbDb: db,
      getUserByEmail: (/** @type {string} */ email) => getAuth().getUserByEmail(email),
    });
    try {
      return await verifyLoginCore(deps, {
        email: String(data.email || ''),
        password: String(data.password || ''),
        totpCode: data.totpCode != null ? String(data.totpCode) : null,
        sha256EmailHash,
      });
    } catch (e) {
      if (e instanceof TransientAuthError) {
        console.error('authVerifyLoginCF transient', e.message);
        throw new HttpsError('unavailable', 'no se pudo verificar ahora, reintentá');
      }
      console.error('authVerifyLoginCF unexpected', e);
      throw new HttpsError('internal', 'error inesperado');
    }
  }
);

/**
 * setPasswordGate — SELF o ADMIN. Setea la password (dual-write atomico
 * auth_secrets + roles). self: targetUid == caller; admin: targetUid ajeno y
 * callerRole == 'admin' (verificado server-side).
 */
export const setPasswordGate = onCall(
  { region: REGION, enforceAppCheck: false, memory: '512MiB', timeoutSeconds: 30, concurrency: 1 },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) throw new HttpsError('unauthenticated', 'login requerido');
    const callerUid = auth.uid;
    const data = req.data || {};
    const targetUid = String(data.targetUid || callerUid);
    const db = getFirestore();
    const callerRole = await _readRole(db, callerUid);
    const authz = authorizeSecretOp({ callerUid, callerRole, targetUid });
    if (!authz.allowed) throw new HttpsError('permission-denied', 'no autorizado');
    // H1 (S04b): el cambio de la PROPIA contraseña exige reauth Google reciente
    // (<=300s). El path admin sobre tercero NO exige reauth del target (ya
    // valido rol server-side via authorizeSecretOp mode='admin').
    if (authz.mode === 'self') {
      _assertRecentGoogleReauth(auth, Math.floor(Date.now() / 1000));
    }
    const deps = _buildAuthSecretsDeps(db);
    // M2 (S04b): rate-limit por UID ANTES de scrypt/transaccion (op costosa).
    // Ventana fija sin lockout (no bloquear admin; recuperacion automatica).
    const rl = await checkAndIncrementRateLimit(
      { fbDb: db, log: (m, e) => console.log(m, e || {}) },
      callerUid,
      'setPasswordGate',
      RATE_LIMITS.setPasswordGate.threshold,
      RATE_LIMITS.setPasswordGate.windowMs
    );
    if (!rl.allowed) {
      await _logAuthGate(db, { op: 'setPasswordGate', uid: callerUid, result: 'rate_limited' });
      throw new HttpsError(
        'resource-exhausted',
        `límite alcanzado, reintentá luego de ${rl.resetAt}`
      );
    }
    try {
      const r = await setPasswordCore(deps, { targetUid, password: String(data.password || '') });
      await _logAuthGate(db, {
        op: 'setPasswordGate',
        uid: callerUid,
        targetUid,
        mode: authz.mode,
        result: 'ok',
      });
      return { ok: r.ok };
    } catch (e) {
      if (e instanceof TransientAuthError) {
        console.error('setPasswordGate transient', e.message);
        throw new HttpsError('unavailable', 'no se pudo guardar ahora, reintentá');
      }
      console.error('setPasswordGate unexpected', e);
      throw new HttpsError('internal', 'error inesperado');
    }
  }
);

/**
 * setTotpGate — ADMIN-OP. Activa TOTP para un usuario (dual-write atomico).
 * Requiere callerRole == 'admin' (TOTP no es self-service por diseño).
 */
export const setTotpGate = onCall(
  { region: REGION, enforceAppCheck: false, memory: '256MiB', timeoutSeconds: 30 },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) throw new HttpsError('unauthenticated', 'login requerido');
    const db = getFirestore();
    const callerRole = await _readRole(db, auth.uid);
    if (callerRole !== 'admin') throw new HttpsError('permission-denied', 'solo admin');
    const data = req.data || {};
    const targetUid = String(data.targetUid || '');
    if (!targetUid) throw new HttpsError('invalid-argument', 'targetUid requerido');
    const deps = _buildAuthSecretsDeps(db);
    // M2 (S04b): rate-limit admin-op por UID antes de la transaccion.
    const rlT = await checkAndIncrementRateLimit(
      { fbDb: db, log: (m, e) => console.log(m, e || {}) },
      auth.uid,
      'authSecretAdminOp',
      RATE_LIMITS.authSecretAdminOp.threshold,
      RATE_LIMITS.authSecretAdminOp.windowMs
    );
    if (!rlT.allowed) {
      await _logAuthGate(db, {
        op: 'setTotpGate',
        uid: auth.uid,
        targetUid,
        result: 'rate_limited',
      });
      throw new HttpsError(
        'resource-exhausted',
        `límite alcanzado, reintentá luego de ${rlT.resetAt}`
      );
    }
    try {
      const r = await setTotpCore(deps, {
        targetUid,
        secretBase32: String(data.secretBase32 || ''),
        enabledBy: String(auth.token?.email || ''),
      });
      await _logAuthGate(db, { op: 'setTotpGate', uid: auth.uid, targetUid, result: 'ok' });
      return { ok: r.ok };
    } catch (e) {
      if (e instanceof TransientAuthError) {
        console.error('setTotpGate transient', e.message);
        throw new HttpsError('unavailable', 'no se pudo guardar ahora, reintentá');
      }
      console.error('setTotpGate unexpected', e);
      throw new HttpsError('internal', 'error inesperado');
    }
  }
);

/**
 * disableTotpGate — ADMIN-OP. Desactiva TOTP de un usuario (dual-write atomico).
 */
export const disableTotpGate = onCall(
  { region: REGION, enforceAppCheck: false, memory: '256MiB', timeoutSeconds: 30 },
  async (req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) throw new HttpsError('unauthenticated', 'login requerido');
    const db = getFirestore();
    const callerRole = await _readRole(db, auth.uid);
    if (callerRole !== 'admin') throw new HttpsError('permission-denied', 'solo admin');
    const data = req.data || {};
    const targetUid = String(data.targetUid || '');
    if (!targetUid) throw new HttpsError('invalid-argument', 'targetUid requerido');
    const deps = _buildAuthSecretsDeps(db);
    // M2 (S04b): rate-limit admin-op por UID antes de la transaccion.
    const rlD = await checkAndIncrementRateLimit(
      { fbDb: db, log: (m, e) => console.log(m, e || {}) },
      auth.uid,
      'authSecretAdminOp',
      RATE_LIMITS.authSecretAdminOp.threshold,
      RATE_LIMITS.authSecretAdminOp.windowMs
    );
    if (!rlD.allowed) {
      await _logAuthGate(db, {
        op: 'disableTotpGate',
        uid: auth.uid,
        targetUid,
        result: 'rate_limited',
      });
      throw new HttpsError(
        'resource-exhausted',
        `límite alcanzado, reintentá luego de ${rlD.resetAt}`
      );
    }
    try {
      const r = await disableTotpCore(deps, { targetUid, deleteFieldValue: FieldValue.delete() });
      await _logAuthGate(db, { op: 'disableTotpGate', uid: auth.uid, targetUid, result: 'ok' });
      return { ok: r.ok };
    } catch (e) {
      if (e instanceof TransientAuthError) {
        console.error('disableTotpGate transient', e.message);
        throw new HttpsError('unavailable', 'no se pudo guardar ahora, reintentá');
      }
      console.error('disableTotpGate unexpected', e);
      throw new HttpsError('internal', 'error inesperado');
    }
  }
);

/**
 * R01 Fase 2 (v1557-dev 2026-11-18) — movePedidoToWaitlistCF.
 *
 * Mueve un pedido `stage='pending'` sin SAP a `/revision_waitlist` y
 * elimina el pedido atómicamente. Garantiza §42 (a lo sumo 1 waitlist
 * abierta por cardCode) via lock atómico `revision_waitlist_locks/{cardCode}`
 * escrito dentro de la misma `runTransaction` (§58 ALL reads before writes).
 *
 * Fail-closed H2: si la pre-tx query falla Y el lock está vacío, rechaza
 * con `failed-precondition` + `{reason: 'preflight-unverifiable'}`. No
 * crea nunca un waitlist "fantasma".
 *
 * Permisos: admin/gerente/interno OR VDE owner OR VDE con
 * `assignedVendorUid === auth.uid`.
 *
 * Reemplaza (cuando el frontend se migre en Fase 3) el flow cliente-side
 * `volverAListaEspera` en index.html. Hoy el frontend NO invoca este CF.
 */
export const movePedidoToWaitlistCF = onCall(
  { region: REGION, cors: true, enforceAppCheck: false, memory: '256MiB', timeoutSeconds: 30 },
  async (/** @type {any} */ req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) throw new HttpsError('unauthenticated', 'login requerido');
    const email = String(auth.token?.email || '').toLowerCase();
    const domain = email.split('@')[1] || '';
    if (domain !== 'shimano.com.ar' && domain !== 'shimano.uy') {
      throw new HttpsError('permission-denied', 'dominio no permitido');
    }
    const data = req.data || {};
    try {
      const r = await movePedidoToWaitlistCore(
        {
          fbDb: getFirestore(),
          log: (/** @type {any} */ m, /** @type {any} */ extra) => console.log(m, extra || {}),
          now: () => Date.now(),
        },
        { auth, pedidoId: String(data.pedidoId || '') }
      );
      return r;
    } catch (e) {
      if (e instanceof HttpsError) throw e;
      if (e && /** @type {any} */ (e)._errorCode) {
        // Propagar `_errorData` del core como `details` del HttpsError
        // para que el cliente pueda distinguir sub-casos del mismo code
        // (ej. failed-precondition con reason='preflight-unverifiable'
        // vs 'stage cambió mid-tx') sin string-matchear el message.
        const errData = /** @type {any} */ (e)._errorData || undefined;
        throw new HttpsError(/** @type {any} */ (e)._errorCode, e.message || 'move fallo', errData);
      }
      // SEC-M5 (HARDENING5 B2, 2026-11-19): Firestore tx errors nativos
      // pueden filtrar docIds/paths. Log full al servidor; mensaje generico
      // ES. Business errors (_errorCode + _errorData) preservados arriba.
      console.error('[movePedidoToWaitlistCF:general]', e);
      throw new HttpsError('internal', 'operacion fallo, reintenta en unos segundos');
    }
  }
);

/**
 * R01 Fase 2 (v1557-dev 2026-11-18) — unifyWaitlistsCF.
 *
 * Unifica múltiples waitlists del mismo cardCode en una (target). Las
 * absorbidas pasan a `stage='consumed'`. El servidor construye el
 * `unifiedPayload` server-side (D12.2 Q4 — NO confía en el cliente).
 *
 * Mismas garantías de §42/§58 que movePedidoToWaitlistCF. Campos
 * inmutables: ownerUid, assignedVendorUid, assignedVendorEmail,
 * ownerVendor, clientCardCode, createdAt del target.
 *
 * Permisos (D12.2 Q4): admin/gerente/interno OR VDE con ownership
 * (assignedVendorUid === auth.uid OR ownerUid === auth.uid) en target
 * Y todos los absorbidos.
 *
 * Reemplaza (cuando el frontend se migre en Fase 3) el flow cliente-side
 * `waitlistUnificarOrden` en index.html. Hoy el frontend NO invoca este CF.
 */
export const unifyWaitlistsCF = onCall(
  { region: REGION, cors: true, enforceAppCheck: false, memory: '256MiB', timeoutSeconds: 60 },
  async (/** @type {any} */ req) => {
    const auth = req.auth;
    if (!auth || !auth.uid) throw new HttpsError('unauthenticated', 'login requerido');
    const email = String(auth.token?.email || '').toLowerCase();
    const domain = email.split('@')[1] || '';
    if (domain !== 'shimano.com.ar' && domain !== 'shimano.uy') {
      throw new HttpsError('permission-denied', 'dominio no permitido');
    }
    const data = req.data || {};
    try {
      const r = await unifyWaitlistsCore(
        {
          fbDb: getFirestore(),
          now: () => Date.now(),
        },
        {
          auth,
          targetWaitlistId: String(data.targetWaitlistId || ''),
          absorbedWaitlistIds: Array.isArray(data.absorbedWaitlistIds)
            ? data.absorbedWaitlistIds
            : [],
        }
      );
      return r;
    } catch (e) {
      if (e instanceof HttpsError) throw e;
      if (e && /** @type {any} */ (e)._errorCode) {
        const errData = /** @type {any} */ (e)._errorData || undefined;
        throw new HttpsError(
          /** @type {any} */ (e)._errorCode,
          e.message || 'unify fallo',
          errData
        );
      }
      // SEC-M5 (HARDENING5 B2, 2026-11-19): Firestore tx errors nativos
      // pueden filtrar docIds/paths de los waitlists absorbidos. Log full
      // al servidor; mensaje generico ES. Business errors preservados arriba.
      console.error('[unifyWaitlistsCF:general]', e);
      throw new HttpsError('internal', 'unify fallo, reintenta en unos segundos');
    }
  }
);
