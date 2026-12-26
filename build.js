// E3 (e2b-perf) — build pipeline con code splitting.
// Produce:
//  - app.bundle.js (shell): entrypoint principal. Contiene Fase 0 pure fns +
//    todos los dominios que necesitan estar disponibles al login (listeners
//    Firestore, funciones cross-scope, product-picker, visitas, etc.) +
//    loader.js + stubs para chunks lazy.
//  - chunks/<name>.js: chunks lazy, uno por dominio de UI que se abre solo al
//    click de un botón. Cargados on-demand por window.loadChunk(name).
//
// Chunks lazy actuales (v3 de este pipeline):
//   - exports-core (1,036 LOC): botón "Exportar a Excel"
//   - exports-advanced (562 LOC): botón "Export para Análisis"
//   - admin-users (799 LOC): panel admin
//
// El shell registra STUBS proxy para los exports window.foo de cada chunk lazy.
// El primer llamado dispara loadChunk, inyecta el <script>, y re-invoca la
// función real (que sobreescribe el stub al load).
//
// Contrato:
// - Shell IIFE con sourcemap inline. Bundle de src/main.js.
// - Chunks IIFE cada uno independiente. Bundle de src/domains/<name>.js.
// - Al load registra window.__phase0 + stubs proxy.
// - No modifica index.html ni sw.js (esos son fuentes editadas a mano).
// - Idempotente: correr N veces produce byte-identical output.
//
// Regenerar tras cualquier cambio en src/**: npm run build && git add app.bundle.js chunks/.

import { mkdir, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';

const ROOT = dirname(fileURLToPath(import.meta.url));
const BUNDLE = join(ROOT, 'app.bundle.js');
const CHUNKS_DIR = join(ROOT, 'chunks');

// Chunks lazy. Se compilan como archivos separados en ./chunks/.
// Cada uno debe listar sus exports window.foo aquí para que el shell genere
// stubs proxy que hagan lazy loadChunk + re-invoke.
const LAZY_CHUNKS = {
  'exports-core': [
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
  ],
  'exports-advanced': [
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
    // v1413 §51 (2026-10-22): Mariano-only, INFRACCIONES MELI desde Firestore.
    'exportInfraccionesMeli',
  ],
  // v1505 (2026-10-28): export + import Excel del Reparto de ingresos.
  // Chunk aparte porque el flow completo (template editable con fórmulas +
  // import con preview + validación por fila + callable applyRepartoManualCF)
  // + ExcelJS lazy = ~15 KB. Admin/gerente only para el import; export
  // visible en el modal Reparto. Pure fns en src/pure/reparto-excel-*.js.
  'exports-reparto': [
    'exportRepartoManualExcel',
    'openRepartoImportDialog',
    'closeRepartoImportDialog',
    'handleRepartoImportFileChange',
    'confirmRepartoImportApply',
  ],
  'admin-users': [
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
  ],
  // v42x+ (2026-08-06): modal FORECAST admin-only. Compara ventas historicas
  // (sku_ventas_snapshot BQ->Firestore) vs Sales Plan cargado por user (Excel
  // SKU + Mes1..Mes6) + politica de inventario (promedio YTD x 3 meses).
  forecast: [
    'openForecastModal',
    'closeForecastModal',
    // v1098+ Fase 1 Sales Plans (Rods/Reels) — slots upload.
    'switchForecastTab',
    'onSalesPlanFileForFamilia',
    // v1103+ Fase 2B Forecast Estadístico — tabla + modal detalle.
    'openForecastStatDetail',
    // v1109+ Fase 3A tabla Recomendación de Compra.
    'onRecoSearchChange',
    'onRecoFamiliaChange',
    'onRecoFilterMinChange',
    'exportRecoExcel',
    // v1112+ F3B: descontinuar / reactivar SKUs.
    'discontinueSku',
    'reactivateSku',
    'onRecoTarjeta',
  ],
  // v810 (2026-09-04) Loop iter 7: PANEL DE CONTROL Mariano-only (v611+).
  // 939 LOC de metricas/health/KPIs que solo abre 1 usuario, on-demand.
  // Cero listeners at login → 100% seguro lazy. Stubs proxy: si el modal
  // esta open y algo llama renderPanelControl antes del load, el stub
  // dispara loadChunk + re-invoke automatico.
  'panel-control': ['openPanelControl', 'closePanelControl', 'renderPanelControl'],
  // v1529 (2026-10-29): DASHBOARD DE VENTAS (admin/gerente/vendedor). Lee la
  // callable dashboardVentasCF (BigQuery) + Chart.js on-demand desde cdnjs.
  'dashboard-ventas': ['openDashboardVentas', 'closeDashboardVentas'],
  // v1540 (2026-11-02) APP-06: PEDIDOS DEL MES (facturación por cliente/SKU).
  // Lee la callable pedidosDelMesCF (BigQuery v_ventas_lineas). Solo desktop.
  'pedidos-del-mes': ['openPedidosDelMes', 'closePedidosDelMes'],
  // Un pedido sugerido por cliente. Lee la callable pedidosRecomendadosCF.
  'pedidos-recomendados': ['openPedidosRecomendados', 'closePedidosRecomendados'],
  'plan-demanda': ['openPlanDemanda', 'closePlanDemanda'],
  // El permiso del botón va en un chunk chico: el paquete principal casi no tiene lugar (ADR-0011).
  'plan-demanda-boton': ['mostrarBotonPlanDemanda'],
  // v1283 (2026-10-20): reemplazo de 'seguimiento' por 'cartera-vendor'.
  // El modal viejo (6 tabs visitas/pedidos/pendientes/oportunidades/duplas) fue
  // tirado completo. El nuevo chunk es un dashboard de analisis de cartera por
  // vendedor leyendo cartera_vendor/{vendorKey} Firestore (snapshot nightly
  // 04:00 ART). Ver docs/superpowers/specs/2026-10-20-cartera-vendor-analisis-design.md
  'cartera-vendor': [
    'openCarteraModal',
    'closeCarteraModal',
    'onCarteraVendorChange',
    'onCarteraChipClick',
    'onCarteraSearchChange',
    'onCarteraSortClick',
    'exportCarteraToExcel',
  ],
  // E4.4 (2026-09-18): CRM MELI modal (admin/gerente). Consulta datos ML
  // (ventas, publicaciones, competencia) scrapeados por pipeline mercado-intelligence
  // + expone a Shimano Pesca. Lazy porque solo Mariano/gerentes lo abren.
  meli: ['openMeliModal', 'closeMeliModal', 'setMeliSubtab'],
  // v1178 (2026-10-07) Perf C1: panel Notificaciones + Alta Clientes.
  // 73 KB raw / ~75-85 KB bundled. Default landing tab para admin/vendedor pero
  // tolerante al delay (listener Firestore inline en index.html sigue en shell —
  // myNotifications + unsubMyNotifs + ensureNotifsListener + updateNotifsBadge).
  // Al abrir el pane, el stub dispara loadChunk y la lista se renderea ~200ms
  // despues. ensureAltaCliListener del ensureAllListeners() tambien stub — el
  // listener se attacha post chunk-load (acceptable: ac-sub-count-mias actualiza
  // al abrir el tab). syncUsersDirectory llamada desde admin-users chunk tambien
  // stub (dedup via loader; ambos cargan en paralelo sin conflicto).
  notificaciones: [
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
  ],
};

/**
 * Pantallas en React: chunks/<nombre>.js. REACT_CHUNK lleva la única copia de React
 * (la versión va en el nombre: sw.js la guarda una vez y no la baja de nuevo) y el resto la usa. Sin sourcemap: al publicar se saca igual y acá solo suma
 * peso contra el límite (ADR-0011).
 */
export const REACT_CHUNK = 'react-19-3-1';
const REACT_CHUNKS = {
  [REACT_CHUNK]: 'src/react/react.ts',
  'cartera-react': 'src/react/cartera/entrada.tsx',
};

/** Reemplaza los import de React por la copia que dejó el chunk `react`. */
const REACT_GLOBAL = {
  name: 'react-global',
  /** @param {import('esbuild').PluginBuild} build */
  setup(build) {
    build.onResolve({ filter: /^react(-dom)?(\/|$)/ }, ({ path }) => ({
      path,
      namespace: 'react-global',
    }));
    build.onLoad({ filter: /.*/, namespace: 'react-global' }, ({ path }) => ({
      contents: `module.exports = window.__react[${JSON.stringify(path)}];`,
    }));
  },
};

function fmtSize(bytes) {
  if (bytes > 1024 * 1024) return (bytes / 1024 / 1024).toFixed(2) + ' MB';
  return (bytes / 1024).toFixed(1) + ' KB';
}

/**
 * TypeScript del servidor: functions/src/<nombre>.ts -> functions/compilado/<nombre>.js.
 * El resultado se guarda en el repo porque el despliegue no compila. Las
 * dependencias quedan afuera del archivo y salen de functions/package.json.
 */
export const FUNCTIONS_TS = ['api', 'cartera-sync'];
const COMPILADO_DIR = join(ROOT, 'functions/compilado');

/** @returns {Promise<Array<{ path: string, text: string }>>} */
export async function compilarFunctions() {
  const { outputFiles } = await esbuild({
    absWorkingDir: ROOT,
    entryPoints: FUNCTIONS_TS.map((n) => `functions/src/${n}.ts`),
    outdir: COMPILADO_DIR,
    bundle: true,
    packages: 'external',
    format: 'esm',
    platform: 'node',
    target: 'node22',
    charset: 'utf8',
    banner: {
      js: '// @ts-nocheck\n// GENERADO por `npm run build` desde functions/src. No editar a mano.',
    },
    write: false,
    logLevel: 'error',
  });
  return outputFiles;
}

async function main() {
  const t0 = Date.now();
  await mkdir(COMPILADO_DIR, { recursive: true });
  for (const { path, text } of await compilarFunctions()) await writeFile(path, text);
  await mkdir(CHUNKS_DIR, { recursive: true });

  // Bundle shell (main.js): incluye todos los imports estáticos + loader + stubs.
  await esbuild({
    entryPoints: [join(ROOT, 'src/main.js')],
    outfile: BUNDLE,
    bundle: true,
    format: 'iife',
    target: 'es2020',
    platform: 'browser',
    minify: true,
    sourcemap: 'inline',
    logLevel: 'info',
  });
  const shellSize = (await stat(BUNDLE)).size;

  // Bundle cada chunk lazy separado. Cada chunk es su propio IIFE.
  const chunkSizes = {};
  for (const chunkName of Object.keys(LAZY_CHUNKS)) {
    const entry = join(ROOT, 'src/domains/' + chunkName + '.js');
    const outfile = join(CHUNKS_DIR, chunkName + '.js');
    await esbuild({
      entryPoints: [entry],
      outfile,
      bundle: true,
      format: 'iife',
      target: 'es2020',
      platform: 'browser',
      minify: true,
      sourcemap: chunkName === 'cartera-vendor' ? false : 'inline',
      logLevel: 'error', // solo errores para no spamear
    });
    chunkSizes[chunkName] = (await stat(outfile)).size;
  }

  for (const [nombre, entrada] of Object.entries(REACT_CHUNKS)) {
    const outfile = join(CHUNKS_DIR, nombre + '.js');
    await esbuild({
      entryPoints: [join(ROOT, entrada)],
      outfile,
      bundle: true,
      format: 'iife',
      target: 'es2020',
      platform: 'browser',
      minify: true,
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
      legalComments: 'none',
      sourcemap: false,
      plugins: nombre === REACT_CHUNK ? [] : [REACT_GLOBAL],
      logLevel: 'error',
    });
    chunkSizes[nombre] = (await stat(outfile)).size;
  }

  const dt = ((Date.now() - t0) / 1000).toFixed(2);
  console.log('[build]', basename(BUNDLE), fmtSize(shellSize), '(shell)');
  for (const [name, size] of Object.entries(chunkSizes)) {
    console.log('[build] chunks/' + name + '.js', fmtSize(size));
  }
  console.log(
    '[build] Total:',
    fmtSize(shellSize + Object.values(chunkSizes).reduce((a, b) => a + b, 0))
  );
  console.log('[build] Done in', dt, 's');
  console.log('[build] Regenerá y commiteá app.bundle.js + chunks/ cada vez que cambies src/**');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[build] FAIL:', err.stack || err.message || err);
    process.exit(1);
  });
}
