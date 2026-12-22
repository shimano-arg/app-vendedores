// @ts-nocheck
// v1098+ Fase 1: import del parser puro. El módulo hace `window.SalesPlanParser`
// como side-effect y también exporta las fns nombradas; usamos side-effect
// porque forecast.js corre en el chunk lazy y window ya está disponible.
import '../pure/sales-plan-parser.js';
import {
  backorderSinCubrir,
  COLUMNAS,
  esDescontinuado,
  mesAPedir,
  mesesEntre,
  nombreMes,
  promedioVenta,
  recomendarMes,
} from '../pure/forecast-recomendado.js';
import { escapeAttr, jsArgAttr } from '../pure/html-safe.js';

// Globals leidos del entorno (declarados en index.html inline o bundle previo):
// fbDb, currentUser, XLSX (cdn), escapeHtml. Mismo patron que otros dominios.
//
// FORECAST - modal admin-only (Mariano). Chunk lazy: se carga solo al primer
// click del boton FORECAST del header. Registrado en build.js LAZY_CHUNKS +
// src/main.js installChunkStubs + sw.js STATIC_ASSETS. Ver CLAUDE.md #18.
//
// v1111 clean: pipeline legacy (SKU + 6 columnas + politica 3m) removido.
// Reemplazado por:
//   - Fase 1 (v1098): Sales Plans mensuales Rods/Reels con formato SUR.
//   - Fase 2B (v1103): Forecast Estadistico (statsforecast pipeline offline).
//   - Fase 3A (v1109): Tabla Recomendacion de Compra.

// v1098+ (Fase 1 Forecast v2): Sales Plans mensuales por familia (Rods/Reels/FG).
// Se guardan en Firestore `sales_plan_cache/{familia}` + snapshot Excel original
// en Storage `forecasts_snapshots/{YYYY-MM}/{familia}.xlsx`.
// El parser puro vive en src/pure/sales-plan-parser.js (attach a window.SalesPlanParser).
// v1108: FG removido del UI (Mariano pidió). Solo Rods + Reels por ahora.
// La rule Firestore sigue aceptando 'fg' por si en el futuro se vuelve a
// activar — no borrarla en storage/firestore.rules hasta confirmar deprecate.
const SALES_PLAN_FAMILIAS = [
  { key: 'rods', label: 'Rods (Cañas)', color: '#0ea5e9' },
  { key: 'reels', label: 'Reels', color: '#8b5cf6' },
];
const _salesPlanCaches = { rods: null, reels: null }; // last loaded doc
let _forecastActiveTab = 'sales-plans'; // 'sales-plans' | 'stat' | 'legacy'

// v1103+ (Fase 2B): Forecast Estadístico — output publicado por
// scripts/forecast/publish_to_firestore.py a forecast_output/{sub_slug}
// + forecast_output_meta/current. 24 subs + 1 meta doc.
let _forecastStatDocs = null; // [{id, subfamilia, forecast[7], metrics, bestModel, versionId}]
let _forecastStatMeta = null; // {generatedAt, versionId, resumen: {...}}
let _forecastStatHistoryCache = null; // { [sub]: [{ds, y}] } cache lazy on-demand

// v1109+ (Fase 3A): Tabla Recomendación de Compra — combina sales plans +
// stock_snapshot + sku_ventas_snapshot para computar recomendado por SKU.
let _recoStockSnapshot = null; // {warehouseBreakdown: {sku:{'11':n,'12':n,...}}, backorder: {sku:n}}
let _recoVentasSnapshot = null; // { [SKU upper]: {meses: {'YYYY-MM': {qty,ars}}} }
let _recoFilterMinRec = true; // "solo mostrar SKUs con recomendado > 0"
let _recoFilterFamilia = 'all'; // 'all' | 'rods' | 'reels'
let _recoSearchText = '';

// v1112+ (F3B): SKUs descontinuados que Mariano marca para excluir del forecast.
// Persisten en Firestore `forecast_config/discontinued_skus` como { skus: [SKU upper], updatedAt, updatedBy }.
let _discontinuedSkus = null; // Set<string upper> o null si no cargado
let _discontinuedMeta = null; // {updatedAt, updatedBy}

let _recoOrden = 'recomendado'; // 'recomendado' | 'monto' | 'sinCubrir', se cambia desde las tarjetas

// Unidades por SKU y mes que piden todos los vendedores. undefined = sin leer;
// null = no se pudo leer.
let _recoPlanDemanda;

// Whitelist de emails con acceso al modal FORECAST. Replica el patron de
// "Analisis" (index.html:12625). Solo Mariano; si otro admin lo necesita
// se agrega aca explicito.
const FORECAST_ALLOWED_EMAILS = ['mariano.erbino@shimano.com.ar', 'erbinomariano@gmail.com'];

function _canForecast() {
  try {
    const email = ((window.currentUser && window.currentUser.email) || '').toLowerCase();
    if (!email) return false;
    return FORECAST_ALLOWED_EMAILS.indexOf(email) >= 0;
  } catch {
    return false;
  }
}

function _renderModalShell() {
  const existing = document.getElementById('forecast-modal');
  if (existing) return existing;
  const el = document.createElement('div');
  el.id = 'forecast-modal';
  el.className = 'modal-overlay';
  // v1306 (2026-10-15): Apple-style modal overlay con backdrop blur.
  el.style.cssText =
    'display:none;position:fixed;inset:0;background:rgba(0,0,0,.3);-webkit-backdrop-filter:saturate(140%) blur(8px);backdrop-filter:saturate(140%) blur(8px);z-index:2050;';
  el.onclick = function (ev) {
    if (ev.target === el) window.closeForecastModal();
  };
  const shellHtml = _buildShellHtml();
  el.innerHTML = shellHtml;
  document.body.appendChild(el);
  _ensureForecastAppleCss();
  return el;
}

function _ensureForecastAppleCss() {
  // v1306: CSS Apple-style inyectado una sola vez al abrir el modal.
  // Skill apple-design: feedback pointerdown, backdrop blur, reduced-motion,
  // typography tracking size-specific.
  if (document.getElementById('forecast-apple-css')) return;
  const style = document.createElement('style');
  style.id = 'forecast-apple-css';
  const css =
    '#forecast-modal .fc-apple *{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","SF Pro Text","Helvetica Neue",sans-serif}' +
    '#forecast-modal .fc-apple-close{border:none;background:rgba(120,120,128,.14);width:30px;height:30px;border-radius:50%;cursor:pointer;color:#86868b;font-size:16px;display:flex;align-items:center;justify-content:center;transition:transform .12s ease-out,background .15s ease,color .15s ease}' +
    '#forecast-modal .fc-apple-close:hover{background:rgba(120,120,128,.22);color:#1d1d1f}' +
    '#forecast-modal .fc-apple-close:active{transform:scale(.9);background:rgba(120,120,128,.3)}' +
    '#forecast-modal .fc-apple-tab{padding:7px 16px;border-radius:980px;border:none;background:transparent;color:#86868b;font-size:12.5px;font-weight:600;letter-spacing:-0.1px;cursor:pointer;transition:background .15s ease,color .15s ease,transform .1s ease-out}' +
    '#forecast-modal .fc-apple-tab:hover{background:rgba(120,120,128,.1);color:#1d1d1f}' +
    '#forecast-modal .fc-apple-tab:active{transform:scale(.97)}' +
    '#forecast-modal .fc-apple-tab.active{background:#1d1d1f;color:#fff}' +
    '#forecast-modal .fc-apple-tab.active:hover{background:#000}' +
    '@media (prefers-reduced-motion:reduce){' +
    '  #forecast-modal .fc-apple-close,#forecast-modal .fc-apple-tab{transition:none !important}' +
    '  #forecast-modal .fc-apple-close:active,#forecast-modal .fc-apple-tab:active{transform:none !important}' +
    '}';
  style.textContent = css;
  document.head.appendChild(style);
}

function _buildShellHtml() {
  // v1306: rediseño Apple-style.
  // v1307 (2026-10-15): tab "Forecast estadístico" removida (decisión Mariano).
  // El forecast por subfamilia (forecast_output/) no agrega valor sobre
  // "Sales Plans" que ya hace recomendación nivel SKU con BO + stock + plan.
  // Shell queda sin tabs bar — una sola vista.
  const modalOuter =
    '<div class="fc-apple" style="position:absolute;inset:1vh 1vw;background:#fbfbfd;border-radius:18px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 70px rgba(0,0,0,.22)">';
  const header =
    '<div style="padding:22px 26px 18px;background:rgba(251,251,253,.92);-webkit-backdrop-filter:saturate(180%) blur(20px);backdrop-filter:saturate(180%) blur(20px);border-bottom:0.5px solid rgba(0,0,0,.08);display:flex;align-items:flex-start;gap:14px">' +
    '<div style="flex:1;min-width:0">' +
    '<h2 style="margin:0 0 4px;font-size:22px;font-weight:700;letter-spacing:-0.5px;color:#1d1d1f">Forecast</h2>' +
    '<div id="forecast-subtitle" style="font-size:13px;letter-spacing:-0.1px;color:#86868b">Sales Plans mensuales + política de inventario</div>' +
    '</div>' +
    '<button class="fc-apple-close" onclick="closeForecastModal()" aria-label="Cerrar">&times;</button>' +
    '</div>';
  const tabSalesPlans =
    '<div id="forecast-tab-sales-plans" style="flex:1;overflow:auto;padding:0;background:#fbfbfd"></div>';
  // v1307: contenedor stat queda oculto para preservar referencias del codigo
  // (switchForecastTab/_renderForecastStatTab existen pero no se invocan
  // desde la UI). Si querés limpiar el codigo entero, es safe borrarlos.
  const tabStat = '<div id="forecast-tab-stat" style="display:none"></div>';
  return modalOuter + header + tabSalesPlans + tabStat + '</div>';
}

// v1098+ Fase 1 + v1103+ Fase 2B + v1105 fix + v1111 clean legacy: switch
// entre tabs Sales Plans / Forecast Estadístico.
window.switchForecastTab = function (tabId) {
  _forecastActiveTab = tabId;
  const sp = document.getElementById('forecast-tab-sales-plans');
  const st = document.getElementById('forecast-tab-stat');
  if (sp) sp.style.display = tabId === 'sales-plans' ? 'block' : 'none';
  if (st) st.style.display = tabId === 'stat' ? 'block' : 'none';
  const btns = document.querySelectorAll('#forecast-tabs-bar .forecast-tab');
  btns.forEach((b) => {
    const active = b.getAttribute('data-tab') === tabId;
    // v1306 Apple-style: toggle class active (los estilos de pill vienen del CSS).
    b.classList.toggle('active', active);
  });
  // v1105 fix: al activar la tab stat, mostrar placeholder inmediato para
  // que se vea algo mientras carga (o si el load ya termino, re-render).
  if (tabId === 'stat') {
    const cont = document.getElementById('forecast-tab-stat');
    if (cont) {
      if (_forecastStatDocs) {
        // Ya cargado: re-render (por si el user viene de otra tab).
        _renderForecastStatTab();
      } else {
        // Aún no cargado: placeholder + load.
        cont.innerHTML =
          '<div class="fc-apple" style="padding:80px 20px;text-align:center;color:#86868b;font-size:14px;letter-spacing:-0.1px">' +
          '<div style="display:inline-block;width:28px;height:28px;border:2.5px solid rgba(0,122,255,.2);border-top-color:#007aff;border-radius:50%;animation:spin 0.75s linear infinite;margin-bottom:16px"></div>' +
          '<div>Cargando forecast desde Firestore</div>' +
          '<style>@keyframes spin{to{transform:rotate(360deg)}}</style>' +
          '</div>';
        _loadForecastOutput()
          .then(_renderForecastStatTab)
          .catch((e) => {
            console.error('[FORECAST stat] load fail', e);
            const c = document.getElementById('forecast-tab-stat');
            if (c) {
              c.innerHTML =
                '<div class="fc-apple" style="padding:80px 20px;text-align:center;line-height:1.5">' +
                '<div style="font-size:16px;font-weight:600;margin-bottom:10px;color:#c7372f;letter-spacing:-0.2px">Error cargando forecast</div>' +
                '<div style="font-size:12.5px;color:#86868b;margin-bottom:18px;letter-spacing:-0.1px">' +
                escapeHtmlSafe(e.message || String(e)) +
                '</div>' +
                '<button onclick="switchForecastTab(\'stat\')" style="padding:9px 18px;background:#007aff;color:#fff;border:none;border-radius:980px;font-weight:600;cursor:pointer;font-size:13px;letter-spacing:-0.1px">Reintentar</button>' +
                '</div>';
            }
          });
      }
    }
  }
};

// ---------------------------------------------------------------------------
// FASE 1 — Sales Plans upload (Rods / Reels / FG)
// ---------------------------------------------------------------------------

function _yearMonthNow() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

function _fmtSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function _fmtDateShort(iso) {
  if (!iso) return '—';
  try {
    const d = iso.toDate ? iso.toDate() : new Date(iso);
    return (
      d.toLocaleDateString('es-AR', { day: '2-digit', month: 'short', year: '2-digit' }) +
      ' ' +
      d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })
    );
  } catch {
    return String(iso);
  }
}

async function _loadSalesPlanCaches() {
  if (!window.fbDb) return;
  await Promise.all(
    SALES_PLAN_FAMILIAS.map(async (f) => {
      try {
        const doc = await window.fbDb.collection('sales_plan_cache').doc(f.key).get();
        _salesPlanCaches[f.key] = doc.exists ? doc.data() : null;
      } catch (e) {
        console.warn('[FORECAST] load sales_plan_cache/' + f.key + ' fail:', e && e.message);
        _salesPlanCaches[f.key] = null;
      }
    })
  );
}

function escapeHtmlSafe(s) {
  if (typeof window.escapeHtml === 'function') return window.escapeHtml(s);
  return String(s == null ? '' : s).replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
  );
}

function _buildSalesPlanSlotHtml(f) {
  const cache = _salesPlanCaches[f.key];
  const rowsCount = cache && Number.isFinite(cache.rowsCount) ? cache.rowsCount : 0;
  const monthsCount =
    cache && Array.isArray(cache.detectedMonths) ? cache.detectedMonths.length : 0;
  const parsedAt = cache && cache.parsedAt ? _fmtDateShort(cache.parsedAt) : '';
  const uploadedBy = cache && cache.uploadedBy ? cache.uploadedBy : '';
  const sourceFilename = cache && cache.sourceFilename ? cache.sourceFilename : '';
  const yearMonth = cache && cache.yearMonth ? cache.yearMonth : '';
  const monthsRange =
    cache && cache.detectedMonths && cache.detectedMonths.length
      ? cache.detectedMonths[0] + ' → ' + cache.detectedMonths[cache.detectedMonths.length - 1]
      : '—';
  const hasCache = !!cache;
  const badge = hasCache
    ? '<div style="padding:4px 8px;background:#16a34a;color:#fff;border-radius:12px;font-size:10px;font-weight:700;letter-spacing:.4px">CARGADO</div>'
    : '<div style="padding:4px 8px;background:#dc2626;color:#fff;border-radius:12px;font-size:10px;font-weight:700;letter-spacing:.4px">FALTA</div>';
  const metaBlock = hasCache
    ? '<div style="display:grid;grid-template-columns:auto 1fr;gap:6px 12px;font-size:11px;padding:10px 12px;background:var(--bg-secondary);border-radius:6px">' +
      '<div style="color:var(--text-muted);font-weight:600">Archivo</div><div style="color:var(--text-primary);font-family:monospace;word-break:break-all">' +
      escapeHtmlSafe(sourceFilename) +
      '</div>' +
      '<div style="color:var(--text-muted);font-weight:600">Subido</div><div style="color:var(--text-primary)">' +
      escapeHtmlSafe(parsedAt) +
      '</div>' +
      '<div style="color:var(--text-muted);font-weight:600">Por</div><div style="color:var(--text-primary)">' +
      escapeHtmlSafe(uploadedBy) +
      '</div>' +
      '<div style="color:var(--text-muted);font-weight:600">Snapshot</div><div style="color:var(--text-primary);font-family:monospace">' +
      escapeHtmlSafe(yearMonth) +
      '</div>' +
      '<div style="color:var(--text-muted);font-weight:600">SKUs</div><div style="color:var(--text-primary);font-weight:700">' +
      rowsCount.toLocaleString('es-AR') +
      '</div>' +
      '<div style="color:var(--text-muted);font-weight:600">Meses</div><div style="color:var(--text-primary);font-weight:700">' +
      monthsCount +
      ' <span style="color:var(--text-muted);font-weight:400">(' +
      escapeHtmlSafe(monthsRange) +
      ')</span></div>' +
      '</div>'
    : '<div style="padding:14px;text-align:center;font-size:12px;color:var(--text-muted);background:var(--bg-secondary);border-radius:6px;border:1px dashed var(--border-subtle)">Aun no subiste el Sales Plan de esta familia.</div>';
  const uploadBtn =
    '<label style="display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:10px 14px;background:' +
    f.color +
    ';color:#fff;border-radius:6px;font-weight:700;font-size:12px;cursor:pointer;letter-spacing:.4px">' +
    '<span>' +
    (hasCache ? '↻ Reemplazar Excel' : '⬆ Cargar Excel') +
    '</span>' +
    '<input type="file" accept=".xlsx,.xls" data-familia="' +
    f.key +
    '" style="display:none" onchange="onSalesPlanFileForFamilia(event, \'' +
    f.key +
    '\')"/>' +
    '</label>';
  const cardHead =
    '<div style="display:flex;align-items:center;gap:10px">' +
    '<div style="width:12px;height:32px;background:' +
    f.color +
    ';border-radius:3px"></div>' +
    '<div style="flex:1"><div style="font-size:14px;font-weight:800;color:var(--text-primary)">' +
    escapeHtmlSafe(f.label) +
    '</div>' +
    '<div style="font-size:11px;color:var(--text-muted);margin-top:2px">Sales Plan mensual · Hoja SAR</div></div>' +
    badge +
    '</div>';
  return (
    '<div style="background:var(--bg-elevated);border:1px solid var(--border-subtle);border-radius:10px;padding:16px;display:flex;flex-direction:column;gap:12px">' +
    cardHead +
    metaBlock +
    uploadBtn +
    '<div id="sales-plan-status-' +
    f.key +
    '" style="font-size:11px;color:var(--text-muted);min-height:14px"></div>' +
    '</div>'
  );
}

function _renderSalesPlansTab() {
  const cont = document.getElementById('forecast-tab-sales-plans');
  if (!cont) return;
  const slots = SALES_PLAN_FAMILIAS.map(_buildSalesPlanSlotHtml).join('');
  const intro =
    '<div style="margin-bottom:16px;padding:12px 14px;background:var(--bg-secondary);border-left:3px solid #0d9488;border-radius:6px;font-size:12px;color:var(--text-secondary);line-height:1.5">' +
    '<b style="color:var(--text-primary)">Fase 1</b> — Cargá los Sales Plans mensuales (Rods / Reels). Se parsea la hoja <b>SAR</b>: SKU, MOQ 12 months, y una columna por mes. ' +
    'El Excel original queda snapshotado en Storage y el parseo queda en Firestore para el cálculo debajo.' +
    '</div>';
  const grid =
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;margin-bottom:24px">' +
    slots +
    '</div>';
  // v1109: contenedor para tabla Recomendación de Compra. Se rellena on-demand
  // via _renderRecoSection() (lazy load de stock_snapshot + sku_ventas_snapshot).
  const recoSection = '<div id="reco-section-container"></div>';
  cont.innerHTML = '<div style="padding:18px">' + intro + grid + recoSection + '</div>';
  _renderRecoSection();
}

window.onSalesPlanFileForFamilia = async function (event, familia) {
  const file = event && event.target && event.target.files && event.target.files[0];
  if (!file) return;
  const statusEl = document.getElementById('sales-plan-status-' + familia);
  const setStatus = (msg, color) => {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.style.color = color || 'var(--text-muted)';
  };
  try {
    if (typeof XLSX === 'undefined') {
      alert('SheetJS (XLSX) no cargado — recargá la app.');
      return;
    }
    if (!window.SalesPlanParser || !window.SalesPlanParser.parseSalesPlanSheet) {
      alert('Parser Sales Plan no cargado. Rebuild bundle.');
      return;
    }
    if (!window.firebase || !window.firebase.storage) {
      alert('Firebase Storage no disponible.');
      return;
    }
    setStatus('Leyendo Excel…');
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const sarName = wb.SheetNames.find(
      (n) =>
        String(n || '')
          .trim()
          .toUpperCase() === 'SAR'
    );
    if (!sarName) {
      setStatus(
        '⚠ El Excel no tiene hoja "SAR". Hojas encontradas: ' + wb.SheetNames.join(', '),
        '#dc2626'
      );
      return;
    }
    const sheet = wb.Sheets[sarName];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
    setStatus('Parseando ' + rows.length + ' filas de hoja "' + sarName + '"…');
    const parsed = window.SalesPlanParser.parseSalesPlanSheet(rows);
    if (!parsed.rows.length) {
      setStatus('⚠ Excel parseado pero sin SKUs válidos.', '#dc2626');
      return;
    }
    const yearMonth = _yearMonthNow();
    const storagePath = 'forecasts_snapshots/' + yearMonth + '/' + familia + '.xlsx';
    setStatus('Subiendo Excel a Storage (' + _fmtSize(file.size) + ')…');
    const storageRef = window.firebase.storage().ref(storagePath);
    await storageRef.put(file, {
      contentType: file.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      customMetadata: {
        familia,
        uploadedBy: (window.currentUser && window.currentUser.email) || '',
        sourceFilename: file.name || '',
      },
    });
    setStatus('Guardando parseo en Firestore (' + parsed.rows.length + ' SKUs)…');
    const uploadedBy = (window.currentUser && window.currentUser.email) || 'unknown';
    const payload = {
      familia,
      parsedAt:
        window.firebase && window.firebase.firestore && window.firebase.firestore.FieldValue
          ? window.firebase.firestore.FieldValue.serverTimestamp()
          : new Date().toISOString(),
      uploadedBy,
      sourceFilename: file.name || '',
      sourceSheet: sarName,
      yearMonth,
      storagePath,
      rowsCount: parsed.rows.length,
      headerRowIndex: parsed.headerRowIndex,
      detectedMonths: parsed.detectedMonths,
      rows: parsed.rows,
    };
    await window.fbDb.collection('sales_plan_cache').doc(familia).set(payload);
    // v1107 fix: guardar cache local con Date real (no el SentinelValue) para
    // que _fmtDateShort no muestre "Invalid Date". El server tiene el ts exacto,
    // el local muestra el momento del upload (aproximado ~1s de diferencia).
    _salesPlanCaches[familia] = Object.assign({}, payload, { parsedAt: new Date() });
    setStatus(
      '✓ OK. ' + parsed.rows.length + ' SKUs × ' + parsed.detectedMonths.length + ' meses.',
      '#16a34a'
    );
    _renderSalesPlansTab();
  } catch (e) {
    console.error('[FORECAST] upload sales plan ' + familia + ' fail:', e);
    setStatus('✗ Error: ' + ((e && e.message) || e), '#dc2626');
    if (e && e.code === 'MONTHS_NOT_FOUND') {
      alert(
        'El Excel no tiene columnas de meses reconocibles.\n\nHeaders esperados: "Jan 2027", "May 2027", "Ene 2027", "2027-01", etc.\n\nDetalle: ' +
          e.message
      );
    }
  } finally {
    if (event && event.target) event.target.value = '';
  }
};

// ---------------------------------------------------------------------------
// F2B — Forecast Estadístico: tabla + detalle
// ---------------------------------------------------------------------------

async function _loadForecastOutput() {
  if (!window.fbDb) throw new Error('Firestore no inicializado');
  console.log('[FORECAST stat] loading forecast_output...');
  const [snap, metaDoc] = await Promise.all([
    window.fbDb.collection('forecast_output').get(),
    window.fbDb.collection('forecast_output_meta').doc('current').get(),
  ]);
  const docs = [];
  snap.forEach((d) => docs.push(Object.assign({ id: d.id }, d.data())));
  docs.sort((a, b) => {
    const wa = (a.metrics && a.metrics.wape) || 999;
    const wb = (b.metrics && b.metrics.wape) || 999;
    return wa - wb;
  });
  _forecastStatDocs = docs;
  _forecastStatMeta = metaDoc.exists ? metaDoc.data() : null;
  console.log('[FORECAST stat] loaded', docs.length, 'docs · meta:', !!_forecastStatMeta);
  return docs;
}

function _wapeBadgeColor(w) {
  if (w == null) return '#64748b';
  if (w < 0.3) return '#16a34a'; // verde - excelente
  if (w < 0.5) return '#84cc16'; // lima - bueno
  if (w < 0.7) return '#eab308'; // amarillo - aceptable
  if (w < 1.0) return '#f97316'; // naranja - pobre
  return '#dc2626'; // rojo - muy pobre
}

function _fmtNum(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  return Number(n).toLocaleString('es-AR', { maximumFractionDigits: 0 });
}

function _fmtWape(w) {
  if (w == null || !Number.isFinite(Number(w))) return '—';
  return (Number(w) * 100).toFixed(0) + '%';
}

function _fmtDsShort(iso) {
  // '2026-10-01' -> 'oct 26'
  try {
    const [y, m] = iso.split('-').map(Number);
    const names = [
      'ene',
      'feb',
      'mar',
      'abr',
      'may',
      'jun',
      'jul',
      'ago',
      'sep',
      'oct',
      'nov',
      'dic',
    ];
    return names[m - 1] + ' ' + String(y).slice(-2);
  } catch {
    return iso;
  }
}

function _renderForecastStatTab() {
  const cont = document.getElementById('forecast-tab-stat');
  if (!cont) return;
  try {
    _renderForecastStatTabImpl(cont);
  } catch (e) {
    console.error('[FORECAST stat] render fail', e);
    cont.innerHTML =
      '<div style="padding:40px 20px;color:#dc2626;line-height:1.6">' +
      '<div style="font-size:16px;font-weight:700;margin-bottom:10px">Error renderizando tab Forecast Estadístico</div>' +
      '<pre style="font-size:11px;background:#fef2f2;padding:12px;border-radius:6px;overflow:auto;white-space:pre-wrap">' +
      escapeHtmlSafe(e.stack || e.message || String(e)) +
      '</pre></div>';
  }
}

function _renderForecastStatTabImpl(cont) {
  const docs = _forecastStatDocs || [];
  const meta = _forecastStatMeta || {};
  const resumen = meta.resumen || {};
  console.log('[FORECAST stat] render — docs:', docs.length, 'meta:', !!meta.generatedAt);
  if (!docs.length) {
    cont.innerHTML =
      '<div style="padding:60px 20px;text-align:center;color:var(--text-muted)">' +
      'No hay forecast_output publicado.<br><br>' +
      'Correr <code>python scripts/forecast/train_prod.py && python scripts/forecast/publish_to_firestore.py</code>.' +
      '</div>';
    return;
  }
  // Meses del forecast (ds del primer doc, se asume igual en todos).
  const monthsIso = (docs[0].forecast || []).map((f) => f.ds);
  const monthHeaders = monthsIso.map(_fmtDsShort);

  // Metrics chip global
  const generated = meta.generatedAt
    ? new Date(meta.generatedAt).toLocaleString('es-AR', {
        day: '2-digit',
        month: 'short',
        year: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';
  const wapeMed =
    resumen.wape_mediano_best_per_series != null
      ? _fmtWape(resumen.wape_mediano_best_per_series)
      : '—';
  const nSubs = resumen.n_subfamilias || docs.length;
  const nLt05 =
    resumen.n_series_wape_lt_0_5 != null ? resumen.n_series_wape_lt_0_5 + '/' + nSubs : '—';
  const nLt03 =
    resumen.n_series_wape_lt_0_3 != null ? resumen.n_series_wape_lt_0_3 + '/' + nSubs : '—';

  const banner =
    '<div style="margin-bottom:14px;padding:12px 14px;background:var(--bg-secondary);border-left:3px solid #0d9488;border-radius:6px;font-size:12px;color:var(--text-secondary);line-height:1.5;display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px">' +
    '<div><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.4px">WAPE mediano</div><div style="font-size:20px;font-weight:800;color:var(--text-primary)">' +
    wapeMed +
    '</div></div>' +
    '<div><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.4px">Subfamilias</div><div style="font-size:20px;font-weight:800;color:var(--text-primary)">' +
    nSubs +
    '</div></div>' +
    '<div><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.4px">WAPE &lt; 30% (excelente)</div><div style="font-size:20px;font-weight:800;color:#16a34a">' +
    nLt03 +
    '</div></div>' +
    '<div><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.4px">WAPE &lt; 50% (bueno)</div><div style="font-size:20px;font-weight:800;color:#84cc16">' +
    nLt05 +
    '</div></div>' +
    '<div><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.4px">Última corrida</div><div style="font-size:13px;font-weight:600;color:var(--text-primary);margin-top:4px">' +
    escapeHtmlSafe(generated) +
    '</div></div>' +
    '</div>';

  // Tabla rows
  const rowsHtml = docs
    .map((d) => {
      const wape = d.metrics && d.metrics.wape != null ? d.metrics.wape : null;
      const bestModel = d.bestModel || '—';
      const forecastMap = {};
      (d.forecast || []).forEach((f) => {
        forecastMap[f.ds] = f.y_hat;
      });
      const monthCells = monthsIso
        .map(
          (ds) =>
            '<td style="padding:8px 10px;text-align:right;font-variant-numeric:tabular-nums;font-weight:600;color:var(--text-primary)">' +
            _fmtNum(forecastMap[ds]) +
            '</td>'
        )
        .join('');
      const total7 = (d.forecast || []).reduce((s, f) => s + (Number(f.y_hat) || 0), 0);
      return (
        '<tr onclick="openForecastStatDetail(\'' +
        escapeAttr(d.id) +
        '\')" style="cursor:pointer;border-bottom:1px solid var(--border-subtle)" onmouseover="this.style.background=\'var(--bg-secondary)\'" onmouseout="this.style.background=\'transparent\'">' +
        '<td style="padding:8px 10px;font-weight:700;color:var(--text-primary)">' +
        escapeHtmlSafe(d.subfamilia || d.id) +
        '</td>' +
        '<td style="padding:8px 10px;font-size:11px;color:var(--text-secondary)">' +
        escapeHtmlSafe(bestModel) +
        '</td>' +
        '<td style="padding:8px 10px;text-align:center"><span style="display:inline-block;padding:3px 8px;border-radius:12px;background:' +
        _wapeBadgeColor(wape) +
        ';color:#fff;font-size:11px;font-weight:700">' +
        _fmtWape(wape) +
        '</span></td>' +
        monthCells +
        '<td style="padding:8px 10px;text-align:right;font-variant-numeric:tabular-nums;font-weight:700;color:#0d9488;background:var(--bg-secondary)">' +
        _fmtNum(total7) +
        '</td>' +
        '</tr>'
      );
    })
    .join('');

  const monthHeadersHtml = monthHeaders
    .map(
      (m) =>
        '<th style="padding:8px 10px;text-align:right;font-size:10px;text-transform:uppercase;letter-spacing:.4px;color:#94a3b8">' +
        escapeHtmlSafe(m) +
        '</th>'
    )
    .join('');

  const table =
    '<div style="overflow:auto;border:1px solid var(--border-subtle);border-radius:8px">' +
    '<table style="width:100%;border-collapse:collapse;font-size:12px">' +
    '<thead style="background:#0f172a;color:#fff"><tr>' +
    '<th style="padding:8px 10px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.4px">Subfamilia</th>' +
    '<th style="padding:8px 10px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.4px">Modelo</th>' +
    '<th style="padding:8px 10px;text-align:center;font-size:10px;text-transform:uppercase;letter-spacing:.4px">WAPE</th>' +
    monthHeadersHtml +
    '<th style="padding:8px 10px;text-align:right;font-size:10px;text-transform:uppercase;letter-spacing:.4px;background:#134e4a">Total 7m</th>' +
    '</tr></thead>' +
    '<tbody>' +
    rowsHtml +
    '</tbody></table></div>';

  const footer =
    '<div style="margin-top:12px;font-size:11px;color:var(--text-muted);line-height:1.5">' +
    '<b>Cómo leer</b>: WAPE (Weighted Absolute Percentage Error) mide el error del modelo relativo al total real: &lt;30% excelente, 30-50% bueno, 50-70% aceptable, &gt;70% pobre. Click en fila para detalle + gráfico. ' +
    'Se elige el modelo con menor WAPE por serie tras backtest rolling-origin (h=2, ventanas=3).' +
    '</div>';

  cont.innerHTML = '<div style="padding:18px">' + banner + table + footer + '</div>';
}

// Cache historia agregada por subfamilia (para gráfico detalle).
async function _loadForecastStatHistory() {
  if (_forecastStatHistoryCache) return _forecastStatHistoryCache;
  // La historia solo está en BQ (~10 años Baraldo + 12 meses Shimano). Como
  // el pipeline la escribe a CSV local, acá no la podemos leer. Alternativa:
  // usar sku_ventas_snapshot que tiene ventas mensuales pero solo grupo PESCA.
  // En F2B.2 solo mostramos forecast+IC (sin overlay historia por ahora).
  _forecastStatHistoryCache = {};
  return _forecastStatHistoryCache;
}

function _buildForecastChartSvg(doc) {
  const fc = doc.forecast || [];
  if (!fc.length)
    return '<div style="padding:30px;text-align:center;color:var(--text-muted)">Sin datos de forecast</div>';
  // Dimensiones
  const W = 640,
    H = 260;
  const padL = 50,
    padR = 20,
    padT = 20,
    padB = 40;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  // Y range: max(hi80) * 1.1
  const maxY = Math.max(1, ...fc.map((f) => Number(f.hi80) || Number(f.y_hat) || 0));
  const minY = 0;
  const scaleX = (i) => padL + (innerW * i) / Math.max(1, fc.length - 1);
  const scaleY = (v) => padT + innerH - (innerH * (v - minY)) / (maxY - minY);

  // Grid + eje Y
  const yTicks = [0, 0.25, 0.5, 0.75, 1]
    .map((r) => {
      const val = minY + r * (maxY - minY);
      const yy = scaleY(val);
      return (
        '<line x1="' +
        padL +
        '" y1="' +
        yy +
        '" x2="' +
        (W - padR) +
        '" y2="' +
        yy +
        '" stroke="#e2e8f0" stroke-width="1"/>' +
        '<text x="' +
        (padL - 6) +
        '" y="' +
        (yy + 4) +
        '" text-anchor="end" font-size="10" fill="#64748b">' +
        _fmtNum(val) +
        '</text>'
      );
    })
    .join('');

  // Eje X (meses)
  const xLabels = fc
    .map((f, i) => {
      const xx = scaleX(i);
      return (
        '<text x="' +
        xx +
        '" y="' +
        (H - padB + 15) +
        '" text-anchor="middle" font-size="10" fill="#64748b">' +
        _fmtDsShort(f.ds) +
        '</text>'
      );
    })
    .join('');

  // Intervalo confianza (band)
  const bandPoints =
    fc.map((f, i) => scaleX(i) + ',' + scaleY(Number(f.hi80) || 0)).join(' ') +
    ' ' +
    fc
      .slice()
      .reverse()
      .map((f, i) => scaleX(fc.length - 1 - i) + ',' + scaleY(Number(f.lo80) || 0))
      .join(' ');
  const band = '<polygon points="' + bandPoints + '" fill="#0d948833" stroke="none"/>';

  // Line forecast + puntos
  const linePoints = fc.map((f, i) => scaleX(i) + ',' + scaleY(Number(f.y_hat) || 0)).join(' ');
  const line =
    '<polyline points="' +
    linePoints +
    '" fill="none" stroke="#0d9488" stroke-width="2.5" stroke-linejoin="round"/>';
  const points = fc
    .map(
      (f, i) =>
        '<circle cx="' +
        scaleX(i) +
        '" cy="' +
        scaleY(Number(f.y_hat) || 0) +
        '" r="4" fill="#0d9488" stroke="#fff" stroke-width="2"/>'
    )
    .join('');
  // Labels de valor
  const valueLabels = fc
    .map((f, i) => {
      const xx = scaleX(i);
      const yy = scaleY(Number(f.y_hat) || 0);
      return (
        '<text x="' +
        xx +
        '" y="' +
        (yy - 8) +
        '" text-anchor="middle" font-size="10" font-weight="700" fill="#0f766e">' +
        _fmtNum(f.y_hat) +
        '</text>'
      );
    })
    .join('');

  const svg =
    '<svg viewBox="0 0 ' +
    W +
    ' ' +
    H +
    '" style="width:100%;max-width:800px;height:auto">' +
    '<rect x="0" y="0" width="' +
    W +
    '" height="' +
    H +
    '" fill="#fff"/>' +
    yTicks +
    xLabels +
    band +
    line +
    points +
    valueLabels +
    '</svg>';
  return svg;
}

window.openForecastStatDetail = function (subId) {
  if (!_forecastStatDocs) return;
  const doc = _forecastStatDocs.find((d) => d.id === subId);
  if (!doc) {
    alert('No se encontró detalle de ' + subId);
    return;
  }
  const existing = document.getElementById('forecast-stat-detail');
  if (existing) existing.remove();

  const el = document.createElement('div');
  el.id = 'forecast-stat-detail';
  el.style.cssText =
    'position:fixed;inset:0;background:rgba(15,23,42,.65);z-index:2100;display:flex;align-items:center;justify-content:center;padding:2vh';
  el.onclick = (ev) => {
    if (ev.target === el) el.remove();
  };

  const wape = doc.metrics && doc.metrics.wape;
  const bias = doc.metrics && doc.metrics.bias;
  const mae = doc.metrics && doc.metrics.mae;
  const rmse = doc.metrics && doc.metrics.rmse;
  const bestModel = doc.bestModel || '—';
  const versionId = doc.versionId || '—';
  const svgHtml = _buildForecastChartSvg(doc);

  const metricsHtml =
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin:14px 0">' +
    '<div style="padding:10px;background:var(--bg-secondary);border-radius:6px"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">Modelo</div><div style="font-weight:700">' +
    escapeHtmlSafe(bestModel) +
    '</div></div>' +
    '<div style="padding:10px;background:var(--bg-secondary);border-radius:6px"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">WAPE</div><div style="font-weight:700;color:' +
    _wapeBadgeColor(wape) +
    '">' +
    _fmtWape(wape) +
    '</div></div>' +
    '<div style="padding:10px;background:var(--bg-secondary);border-radius:6px"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">Bias</div><div style="font-weight:700">' +
    (bias != null ? (bias * 100).toFixed(0) + '%' : '—') +
    '</div></div>' +
    '<div style="padding:10px;background:var(--bg-secondary);border-radius:6px"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">MAE</div><div style="font-weight:700">' +
    _fmtNum(mae) +
    '</div></div>' +
    '<div style="padding:10px;background:var(--bg-secondary);border-radius:6px"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">RMSE</div><div style="font-weight:700">' +
    _fmtNum(rmse) +
    '</div></div>' +
    '</div>';

  const tableHtml =
    '<table style="width:100%;font-size:12px;border-collapse:collapse;margin-top:10px">' +
    '<thead style="background:#0f172a;color:#fff"><tr>' +
    '<th style="padding:6px 10px;text-align:left">Mes</th>' +
    '<th style="padding:6px 10px;text-align:right">Forecast</th>' +
    '<th style="padding:6px 10px;text-align:right">IC 80% bajo</th>' +
    '<th style="padding:6px 10px;text-align:right">IC 80% alto</th>' +
    '</tr></thead><tbody>' +
    (doc.forecast || [])
      .map(
        (f) =>
          '<tr style="border-bottom:1px solid var(--border-subtle)"><td style="padding:6px 10px">' +
          escapeHtmlSafe(_fmtDsShort(f.ds)) +
          '</td>' +
          '<td style="padding:6px 10px;text-align:right;font-weight:700">' +
          _fmtNum(f.y_hat) +
          '</td>' +
          '<td style="padding:6px 10px;text-align:right;color:var(--text-muted)">' +
          _fmtNum(f.lo80) +
          '</td>' +
          '<td style="padding:6px 10px;text-align:right;color:var(--text-muted)">' +
          _fmtNum(f.hi80) +
          '</td></tr>'
      )
      .join('') +
    '</tbody></table>';

  const content =
    '<div style="background:var(--bg-elevated);border-radius:12px;padding:24px;max-width:820px;width:100%;max-height:96vh;overflow:auto;box-shadow:0 20px 60px rgba(0,0,0,.4)">' +
    '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">' +
    '<div><div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.4px">Subfamilia</div><div style="font-size:22px;font-weight:800">' +
    escapeHtmlSafe(doc.subfamilia || doc.id) +
    '</div></div>' +
    '<button onclick="document.getElementById(\'forecast-stat-detail\').remove()" style="background:transparent;border:1px solid var(--border-subtle);border-radius:6px;padding:6px 12px;cursor:pointer;font-weight:700">Cerrar</button>' +
    '</div>' +
    metricsHtml +
    '<div style="background:#fff;padding:8px;border-radius:8px;margin-top:10px;border:1px solid var(--border-subtle)">' +
    svgHtml +
    '</div>' +
    tableHtml +
    '<div style="margin-top:14px;font-size:11px;color:var(--text-muted)">Version: <code>' +
    escapeHtmlSafe(versionId) +
    '</code> · Approach: ' +
    escapeHtmlSafe((doc.config || {}).approach || '—') +
    '</div>' +
    '</div>';
  el.innerHTML = content;
  document.body.appendChild(el);
};

window.openForecastModal = async function () {
  if (!_canForecast()) {
    alert('FORECAST es solo para Mariano (admin).');
    return;
  }
  const el = _renderModalShell();
  el.style.display = 'block';
  _recoPlanDemanda = undefined; // los vendedores lo cambian durante el día
  // Fase 1: cargar Sales Plans caches + renderizar tab default.
  _renderSalesPlansTab();
  _loadSalesPlanCaches()
    .then(_renderSalesPlansTab)
    .catch(() => {});
};

window.closeForecastModal = function () {
  const el = document.getElementById('forecast-modal');
  if (el) el.style.display = 'none';
};

// ---------------------------------------------------------------------------
// F3A — Tabla Recomendación de Compra (tab Sales Plans)
// ---------------------------------------------------------------------------

// El navegador no lee el Plan de demanda: el total lo entrega el servidor.
async function _loadPlanDemanda() {
  try {
    const r = await window.firebase
      .app()
      .functions('southamerica-east1')
      .httpsCallable('planDemandaCF')({ accion: 'totales', meses: 24 });
    if (!r.data.porMes) throw new Error('respuesta sin detalle por mes');
    _recoPlanDemanda = r.data.porMes;
  } catch (e) {
    console.warn('[FORECAST reco] plan de demanda:', e && (e.code || e.message));
    _recoPlanDemanda = null;
  }
}

async function _loadDiscontinuedSkus() {
  if (!window.fbDb) return;
  try {
    const doc = await window.fbDb.collection('forecast_config').doc('discontinued_skus').get();
    if (doc.exists) {
      const d = doc.data() || {};
      const arr = Array.isArray(d.skus) ? d.skus : [];
      _discontinuedSkus = new Set(arr.map((s) => String(s).trim().toUpperCase()));
      _discontinuedMeta = { updatedAt: d.updatedAt, updatedBy: d.updatedBy };
    } else {
      _discontinuedSkus = new Set();
      _discontinuedMeta = null;
    }
  } catch (e) {
    console.warn('[FORECAST reco] load discontinued fail:', e && e.message);
    _discontinuedSkus = new Set();
  }
}

async function _saveDiscontinuedSkus() {
  if (!window.fbDb || !_discontinuedSkus) return;
  const uid = (window.currentUser && window.currentUser.email) || 'unknown';
  const payload = {
    skus: Array.from(_discontinuedSkus).sort(),
    updatedAt: new Date().toISOString(),
    updatedBy: uid,
  };
  await window.fbDb.collection('forecast_config').doc('discontinued_skus').set(payload);
  _discontinuedMeta = { updatedAt: payload.updatedAt, updatedBy: payload.updatedBy };
}

async function _loadRecoData() {
  if (!window.fbDb) throw new Error('Firestore no inicializado');
  const promises = [];
  if (!_discontinuedSkus) promises.push(_loadDiscontinuedSkus());
  if (_recoPlanDemanda === undefined) promises.push(_loadPlanDemanda());
  if (!_recoStockSnapshot) {
    promises.push(
      Promise.all(
        ['stock_snapshot', 'stock_snapshot_app'].map((id) =>
          window.fbDb.collection('app_config').doc(id).get()
        )
      ).then(([stock, app]) => {
        // Sin esto el recomendado daría cualquier número.
        const wh = stock.exists && stock.data().warehouseBreakdown;
        if (!wh) throw new Error('no se pudo leer el stock');
        // El backorder válido es el que genera la app, no el de SAP.
        const backorder = app.exists && app.data().backorderBySkuApp;
        if (!backorder) throw new Error('no se pudo leer el backorder');
        _recoStockSnapshot = { warehouseBreakdown: JSON.parse(wh), backorder };
      })
    );
  }
  if (!_recoVentasSnapshot) {
    promises.push(
      window.fbDb
        .collection('sku_ventas_snapshot')
        .get()
        .then((snap) => {
          const map = {};
          snap.forEach((doc) => {
            const d = doc.data();
            if (!d || !d.sku) return;
            map[String(d.sku).trim().toUpperCase()] = { meses: d.meses || {} };
          });
          _recoVentasSnapshot = map;
        })
    );
  }
  await Promise.all(promises);
}

function _computeSalesPlanFuturo(row) {
  // Suma los meses de row.months desde el mes actual (inclusive) hasta el
  // último mes del sales plan. Los meses son 'YYYY-MM'.
  if (!row || !row.months) return 0;
  const currentKey = _yearMonthNow();
  let sum = 0;
  Object.keys(row.months).forEach((k) => {
    if (k >= currentKey) sum += Number(row.months[k] || 0);
  });
  return sum;
}

function _mesRecomendado() {
  return mesAPedir([_salesPlanCaches.rods, _salesPlanCaches.reels], _yearMonthNow());
}

function _computeRecommendations() {
  // Combina Rods + Reels sales plans + stock + backorder + ventas promedio.
  // Retorna array de rows con todos los campos + recomendado.
  const rows = [];
  const familias = ['rods', 'reels'];
  const actual = _yearMonthNow();
  const objetivo = _mesRecomendado();
  const meses = mesesEntre(actual, objetivo);
  for (const fam of familias) {
    const cache = _salesPlanCaches[fam];
    if (!cache || !cache.rows) continue;
    for (const spRow of cache.rows) {
      const sku = String(spRow.sku || '').trim();
      const skuUpper = sku.toUpperCase();
      const discManual = !!(_discontinuedSkus && _discontinuedSkus.has(skuUpper));
      const discExcel = esDescontinuado(spRow.estado);
      const stockWh =
        (_recoStockSnapshot &&
          _recoStockSnapshot.warehouseBreakdown &&
          _recoStockSnapshot.warehouseBreakdown[sku]) ||
        {};
      const stockLibre = Number(stockWh['11'] || 0);
      const enTransito = Number(stockWh['12'] || 0);
      const backorder = Number(
        (_recoStockSnapshot && _recoStockSnapshot.backorder && _recoStockSnapshot.backorder[sku]) ||
          0
      );
      const ventas = _recoVentasSnapshot[skuUpper]?.meses;
      const venta3 = promedioVenta(ventas, actual, 3);
      const venta6 = promedioVenta(ventas, actual, 6);
      const salesPlanFut = _computeSalesPlanFuturo(spRow);
      const moq = Number(spRow.moq || 0);
      const plan = _recoPlanDemanda ? _recoPlanDemanda[skuUpper] || {} : null;
      const planDemanda = plan ? meses.reduce((s, m) => s + (plan[m] || 0), 0) : null;
      const recomendado =
        discManual || discExcel
          ? 0
          : recomendarMes({
              stock: stockLibre,
              transito: enTransito,
              backorder,
              ventaMensual: venta3,
              forecast: spRow.months || {},
              plan,
              moq,
              actual,
              objetivo,
            });
      const fob = Number(spRow.fob || 0);
      rows.push({
        familia: fam,
        sku,
        description: spRow.description || '',
        moq,
        stockLibre,
        enTransito,
        backorder,
        venta3: Math.round(venta3 * 10) / 10,
        venta6: Math.round(venta6 * 10) / 10,
        sinCubrir: backorderSinCubrir({
          stock: stockLibre,
          transito: enTransito,
          backorder,
          forecast: spRow.months || {},
          actual,
          objetivo,
        }),
        salesPlanFut,
        planDemanda,
        recomendado,
        disc: discManual || discExcel ? 'DISC' : '-',
        discManual,
        estado: spRow.estado || '',
        fob,
        monto: Math.round(recomendado * fob * 100) / 100,
      });
    }
  }
  rows.sort((a, b) => b[_recoOrden] - a[_recoOrden]);
  return rows;
}

function _fmtInt(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  return Math.round(Number(n)).toLocaleString('es-AR');
}

function _renderRecoSection() {
  const cont = document.getElementById('reco-section-container');
  if (!cont) return;
  try {
    _renderRecoSectionImpl(cont);
  } catch (e) {
    console.error('[FORECAST reco] render fail', e);
    cont.innerHTML =
      '<div style="padding:20px;color:#dc2626">' +
      '<div style="font-weight:700;margin-bottom:8px">Error renderizando tabla recomendación</div>' +
      '<pre style="font-size:11px;background:#fef2f2;padding:10px;border-radius:6px;overflow:auto;white-space:pre-wrap">' +
      escapeHtmlSafe(e.stack || e.message || String(e)) +
      '</pre></div>';
  }
}

function _renderRecoSectionImpl(cont) {
  const anyLoaded = !!(_salesPlanCaches.rods || _salesPlanCaches.reels);
  if (!anyLoaded) {
    cont.innerHTML = '';
    return;
  }
  if (!_recoStockSnapshot || !_recoVentasSnapshot || _recoPlanDemanda === undefined) {
    cont.innerHTML =
      '<div style="padding:40px 18px;text-align:center;color:var(--text-muted)">' +
      '<div style="display:inline-block;width:24px;height:24px;border:3px solid #0d9488;border-top-color:transparent;border-radius:50%;animation:spin 0.8s linear infinite;margin-bottom:10px"></div>' +
      '<div>Cargando stock + ventas históricas...</div>' +
      '<style>@keyframes spin{to{transform:rotate(360deg)}}</style></div>';
    _loadRecoData()
      .then(_renderRecoSection)
      .catch((e) => {
        console.error('[FORECAST reco] load fail', e);
        cont.innerHTML =
          '<div style="padding:20px;color:#dc2626">Error cargando datos: ' +
          escapeHtmlSafe(e.message || String(e)) +
          '</div>';
      });
    return;
  }
  const allRows = _computeRecommendations();
  const searchLc = _recoSearchText.trim().toLowerCase();
  const buscadas = allRows.filter(
    (r) =>
      !searchLc ||
      r.sku.toLowerCase().includes(searchLc) ||
      r.description.toLowerCase().includes(searchLc)
  );
  const deFamilia = buscadas.filter(
    (r) => _recoFilterFamilia === 'all' || r.familia === _recoFilterFamilia
  );
  // Esa tarjeta muestra todos los que esperan mercadería, también los DISC.
  const rows = deFamilia.filter((r) =>
    _recoOrden === 'sinCubrir' ? r.sinCubrir > 0 : !_recoFilterMinRec || r.recomendado > 0
  );
  const mes = nombreMes(_mesRecomendado());

  const header =
    '<div style="margin-bottom:12px"><div style="font-size:18px;font-weight:800;color:var(--text-primary)">Recomendación de Compra para ' +
    mes +
    '</div>' +
    '<div style="font-size:11px;color:var(--text-muted);margin-top:2px">Solo lo que falta para ' +
    mes +
    ', contando el stock, lo ya pedido y lo que se va a vender antes, más el backorder sin cubrir</div></div>';

  const filters =
    '<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px;padding:10px;background:var(--bg-secondary);border-radius:6px">' +
    '<input type="text" id="reco-search" placeholder="Buscar SKU o descripcion..." value="' +
    escapeHtmlSafe(_recoSearchText) +
    '" oninput="onRecoSearchChange(event)" style="flex:1;min-width:200px;padding:6px 10px;border:1px solid var(--border-subtle);border-radius:4px;font-size:12px;background:var(--bg-elevated);color:var(--text-primary)"/>' +
    '<select onchange="onRecoFamiliaChange(event)" style="padding:6px 10px;border:1px solid var(--border-subtle);border-radius:4px;font-size:12px;background:var(--bg-elevated);color:var(--text-primary)">' +
    '<option value="all"' +
    (_recoFilterFamilia === 'all' ? ' selected' : '') +
    '>Todas las familias</option>' +
    '<option value="rods"' +
    (_recoFilterFamilia === 'rods' ? ' selected' : '') +
    '>Solo Rods (Cañas)</option>' +
    '<option value="reels"' +
    (_recoFilterFamilia === 'reels' ? ' selected' : '') +
    '>Solo Reels</option>' +
    '</select>' +
    '<label style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;font-size:12px;color:var(--text-primary);cursor:pointer">' +
    '<input type="checkbox"' +
    (_recoFilterMinRec ? ' checked' : '') +
    ' onchange="onRecoFilterMinChange(event)"/>' +
    'Solo con recomendado &gt; 0</label>' +
    '<button onclick="exportRecoExcel()" style="padding:6px 12px;background:#16a34a;color:#fff;border:none;border-radius:4px;font-size:12px;font-weight:700;cursor:pointer">⬇ Bajar todo a Excel</button>' +
    '</div>';

  const rowsHtml = rows
    .map((r) => {
      const recColor = r.recomendado > 0 ? '#dc2626' : '#94a3b8';
      return (
        '<tr style="border-bottom:1px solid var(--border-subtle)">' +
        '<td style="padding:6px 8px;text-align:center"><span style="display:inline-block;padding:2px 6px;border-radius:10px;background:' +
        (r.familia === 'rods' ? '#0ea5e9' : '#8b5cf6') +
        ';color:#fff;font-size:10px;font-weight:700">' +
        (r.familia === 'rods' ? 'ROD' : 'REEL') +
        '</span></td>' +
        '<td style="padding:6px 8px;text-align:center;font-family:monospace;font-size:11px;color:var(--text-primary);font-weight:700">' +
        escapeHtmlSafe(r.sku) +
        '</td>' +
        '<td style="padding:6px 8px;font-size:11px;color:var(--text-secondary);max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' +
        escapeHtmlSafe(r.description) +
        '">' +
        escapeHtmlSafe(r.description) +
        '</td>' +
        '<td style="padding:6px 8px;text-align:center;font-size:11px;font-weight:700;color:' +
        (r.disc === 'DISC' ? '#dc2626' : 'var(--text-muted)') +
        '" title="' +
        escapeAttr(r.estado || (r.discManual ? 'Marcado a mano' : '')) +
        '">' +
        r.disc +
        '</td>' +
        '<td style="padding:6px 8px;text-align:center;font-variant-numeric:tabular-nums;color:var(--text-muted);font-size:11px">' +
        _fmtInt(r.moq) +
        '</td>' +
        '<td style="padding:6px 8px;text-align:center;font-variant-numeric:tabular-nums;color:var(--text-primary)">' +
        _fmtInt(r.stockLibre) +
        '</td>' +
        '<td style="padding:6px 8px;text-align:center;font-variant-numeric:tabular-nums;color:var(--text-muted)">' +
        _fmtInt(r.enTransito) +
        '</td>' +
        '<td style="padding:6px 8px;text-align:center;font-variant-numeric:tabular-nums;color:#dc2626">' +
        _fmtInt(r.backorder) +
        '</td>' +
        '<td style="padding:6px 8px;text-align:center;font-variant-numeric:tabular-nums;color:var(--text-secondary)">' +
        _fmtInt(r.venta3) +
        '</td>' +
        '<td style="padding:6px 8px;text-align:center;font-variant-numeric:tabular-nums;color:var(--text-secondary)">' +
        _fmtInt(r.venta6) +
        '</td>' +
        '<td style="padding:6px 8px;text-align:center;font-variant-numeric:tabular-nums;color:var(--text-primary);font-weight:600">' +
        _fmtInt(r.salesPlanFut) +
        '</td>' +
        '<td style="padding:6px 8px;text-align:center;font-variant-numeric:tabular-nums;color:var(--text-primary);font-weight:600">' +
        _fmtInt(r.planDemanda) +
        '</td>' +
        '<td style="padding:6px 8px;text-align:center"><span style="display:inline-block;padding:4px 10px;border-radius:12px;background:' +
        recColor +
        ';color:#fff;font-size:12px;font-weight:800;min-width:50px">' +
        _fmtInt(r.recomendado) +
        '</span></td>' +
        '<td style="padding:6px 8px;text-align:center">' +
        _botonDescontinuar(r) +
        '</td>' +
        '</tr>'
      );
    })
    .join('');

  // v1112: min-width para forzar scroll horizontal si no cabe la columna
  // Acción. Sin esto, table width:100% comprime todo y la última columna
  // queda fuera del viewport sin scroll visible.
  const table =
    '<div style="overflow:auto;max-height:60vh;border:1px solid var(--border-subtle);border-radius:8px">' +
    '<table style="width:100%;min-width:1340px;border-collapse:collapse;font-size:12px">' +
    '<thead style="background:#0f172a;color:#fff;position:sticky;top:0;z-index:1"><tr>' +
    COLUMNAS.map(
      (c) =>
        '<th style="padding:8px;text-align:center;font-size:10px;text-transform:uppercase" title="' +
        (c.ayuda || '') +
        '">' +
        c.titulo +
        '</th>'
    ).join('') +
    '<th style="padding:8px;text-align:center;font-size:10px;text-transform:uppercase" title="Marcar un SKU como descontinuado o quitarle la marca">Acción</th>' +
    '</tr></thead><tbody>' +
    (rows.length
      ? rowsHtml
      : '<tr><td colspan="14" style="padding:40px;text-align:center;color:var(--text-muted)">Sin resultados con los filtros actuales</td></tr>') +
    '</tbody></table></div>';

  const footer =
    '<div style="margin-top:8px;font-size:10px;color:var(--text-muted)">' +
    'Mostrando ' +
    _fmtInt(rows.length) +
    ' de ' +
    _fmtInt(allRows.length) +
    ' SKUs · ' +
    'Plan de demanda suma lo que cargaron todos los vendedores hasta ' +
    mes +
    '. Recomendado se redondea al múltiplo de MOQ superior. Los DISC no se recomiendan.' +
    (_recoPlanDemanda
      ? ''
      : ' <b style="color:#dc2626">No se pudo leer el Plan de demanda: se calculó solo con la venta. Cerrá y volvé a abrir Forecast.</b>') +
    '</div>';

  cont.innerHTML =
    '<div style="padding:18px 18px 30px">' +
    _tarjetas(buscadas, deFamilia) +
    header +
    filters +
    table +
    footer +
    '</div>';
}

function _botonDescontinuar(r) {
  // Los que marca el Excel se cambian en el Excel.
  if (r.disc === 'DISC' && !r.discManual) return '';
  const [accion, titulo, icono] = r.discManual
    ? ['reactivateSku', 'Quitar la marca de descontinuado', '↩']
    : ['discontinueSku', 'Descontinuar este SKU', '🗑'];
  return (
    '<button onclick="' +
    accion +
    '(' +
    jsArgAttr(r.sku) +
    ')" title="' +
    titulo +
    '" style="background:transparent;border:1px solid var(--border-subtle);border-radius:4px;padding:4px 8px;cursor:pointer;font-size:14px;color:var(--text-muted)">' +
    icono +
    '</button>'
  );
}

/**
 * Tarjetas sobre la tabla: Unidades y Monto la ordenan; las demás la filtran.
 * @param {any[]} buscadas filas según la búsqueda
 * @param {any[]} deFamilia las mismas, de la familia elegida
 */
function _tarjetas(buscadas, deFamilia) {
  const suma = (filas, campo) => filas.reduce((s, r) => s + r[campo], 0);

  // Leídos antes de guardar el estado y el precio.
  const viejos = Object.values(_salesPlanCaches).some(
    (c) => c && c.rows && c.rows.some((r) => r.estado === undefined)
  );
  const usd = (n) => (viejos ? '—' : 'US$ ' + _fmtInt(n));
  const conPedido = deFamilia.filter((r) => r.recomendado > 0);
  const esperan = deFamilia.filter((r) => r.sinCubrir > 0);
  const sinPrecio = conPedido.filter((r) => !r.fob).length;
  const tarjeta = (clave, titulo, valor, detalle, activa, color) =>
    '<button data-tarjeta="' +
    clave +
    '" aria-pressed="' +
    activa +
    '" onclick="onRecoTarjeta(\'' +
    clave +
    '\')" style="flex:1;min-width:190px;text-align:left;padding:14px 16px;cursor:pointer;border-radius:10px;background:var(--bg-elevated);color:var(--text-primary);border:2px solid ' +
    (activa ? color : 'var(--border-subtle)') +
    '"><span style="display:block;font-size:12px;font-weight:700;color:var(--text-muted)">' +
    titulo +
    '</span><span style="display:block;font-size:24px;font-weight:800;margin:4px 0;font-variant-numeric:tabular-nums">' +
    valor +
    '</span><span style="display:block;font-size:11px;font-weight:400;color:var(--text-muted)">' +
    detalle +
    '</span></button>';
  const familia = (clave, titulo, color) => {
    const filas = buscadas.filter((r) => r.familia === clave);
    const activa = _recoFilterFamilia === clave;
    return tarjeta(
      clave,
      titulo,
      _fmtInt(suma(filas, 'recomendado')) + ' u.',
      usd(suma(filas, 'monto')) +
        (activa ? ' · tocá para ver todo' : ' · tocá para ver solo estos'),
      activa,
      color
    );
  };
  return (
    '<div style="display:flex;flex-wrap:wrap;gap:12px;margin-bottom:20px">' +
    tarjeta(
      'recomendado',
      'Unidades',
      _fmtInt(suma(deFamilia, 'recomendado')),
      'En ' + _fmtInt(conPedido.length) + ' SKUs · tocá para ordenar',
      _recoOrden === 'recomendado',
      '#0d9488'
    ) +
    tarjeta(
      'monto',
      'Monto',
      usd(suma(deFamilia, 'monto')),
      'Precio SUR FOB' +
        (sinPrecio && !viejos ? ' · ' + _fmtInt(sinPrecio) + ' SKUs sin precio' : '') +
        ' · tocá para ordenar',
      _recoOrden === 'monto',
      '#0d9488'
    ) +
    tarjeta(
      'sinCubrir',
      'Backorder sin cubrir',
      _fmtInt(suma(deFamilia, 'sinCubrir')) + ' u.',
      'En ' +
        _fmtInt(esperan.length) +
        ' SKUs, ' +
        _fmtInt(esperan.filter((r) => r.disc === 'DISC').length) +
        ' DISC · tocá para ' +
        (_recoOrden === 'sinCubrir' ? 'ver todo' : 'verlos'),
      _recoOrden === 'sinCubrir',
      '#dc2626'
    ) +
    familia('rods', 'Cañas', '#0ea5e9') +
    familia('reels', 'Reels', '#8b5cf6') +
    '</div>' +
    (viejos
      ? '<div role="status" style="margin-bottom:16px;padding:10px 14px;border-radius:8px;border:1px solid #d97706;font-size:12px;color:var(--text-primary)">Para ver los descontinuados y el monto, volvé a cargar los Excel de Rods y Reels con “Reemplazar Excel”. Hasta entonces la recomendación puede incluir descontinuados.</div>'
      : '')
  );
}

window.onRecoTarjeta = function (clave) {
  if (clave === 'rods' || clave === 'reels')
    _recoFilterFamilia = _recoFilterFamilia === clave ? 'all' : clave;
  else _recoOrden = clave === 'sinCubrir' && _recoOrden === clave ? 'recomendado' : clave;
  _renderRecoSection();
};

window.onRecoSearchChange = function (ev) {
  _recoSearchText = ev.target.value || '';
  _renderRecoSection();
  // Restaurar focus + caret al input
  setTimeout(() => {
    const inp = document.getElementById('reco-search');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }, 0);
};

window.onRecoFamiliaChange = function (ev) {
  _recoFilterFamilia = ev.target.value || 'all';
  _renderRecoSection();
};

window.onRecoFilterMinChange = function (ev) {
  _recoFilterMinRec = !!ev.target.checked;
  _renderRecoSection();
};

window.exportRecoExcel = function () {
  if (typeof XLSX === 'undefined') {
    alert('SheetJS (XLSX) no cargado');
    return;
  }
  const rows = _computeRecommendations();
  const familias = { rods: 'Rods (Cañas)', reels: 'Reels' };
  const aoa = [
    [...COLUMNAS.map((c) => c.titulo), 'Backorder sin cubrir', 'Precio FOB US$', 'Monto US$'],
    ...rows.map((r) => [
      ...COLUMNAS.map((c) => (c.campo === 'familia' ? familias[r.familia] : r[c.campo])),
      r.sinCubrir,
      r.fob || null,
      r.fob ? r.monto : null,
    ]),
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [...COLUMNAS.map((c) => ({ wch: c.ancho })), { wch: 20 }, { wch: 15 }, { wch: 12 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Pedido ' + nombreMes(_mesRecomendado()));
  const hoy = new Date();
  const stamp =
    hoy.getFullYear() +
    '-' +
    String(hoy.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(hoy.getDate()).padStart(2, '0');
  XLSX.writeFile(wb, 'Recomendacion_Compra_' + stamp + '.xlsx');
};

// v1112 F3B: descontinuar / reactivar SKUs.
window.discontinueSku = async function (sku) {
  if (!_discontinuedSkus) _discontinuedSkus = new Set();
  const upper = String(sku).trim().toUpperCase();
  if (
    !confirm(
      'Descontinuar ' +
        sku +
        '?\n\nQueda marcado como DISC y sin recomendación. Para volver atrás, buscalo en la tabla sin el filtro de recomendado y tocá ↩.'
    )
  ) {
    return;
  }
  _discontinuedSkus.add(upper);
  try {
    await _saveDiscontinuedSkus();
    _renderRecoSection();
  } catch (e) {
    _discontinuedSkus.delete(upper);
    alert('Error guardando: ' + (e.message || e));
  }
};

window.reactivateSku = async function (sku) {
  if (!_discontinuedSkus) return;
  const upper = String(sku).trim().toUpperCase();
  _discontinuedSkus.delete(upper);
  try {
    await _saveDiscontinuedSkus();
    _renderRecoSection();
  } catch (e) {
    _discontinuedSkus.add(upper);
    alert('Error guardando: ' + (e.message || e));
  }
};
