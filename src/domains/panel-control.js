// @ts-nocheck
// PANEL DE CONTROL (v611, 2026-08-24).
//
// Seccion visible SOLO para Mariano (admin + email whitelist) que muestra
// estado de salud + KPIs de la app para anticipar problemas antes de que
// caiga en produccion.
//
// Fuentes de datos (iteracion 1 = solo Firestore, ya en memoria):
// - STOCK_UPDATED_AT: last update del stock snapshot (SAP source).
// - globalPedidos: array de pedidos-app (breakdown por stage, backorder).
// - STOCK_BACKORDER + STOCK_BACKORDER_APP: totales.
// - opsLogCache: ultimos ops logueados.
//
// Iteracion 2 agrega cards de GitHub Actions status (CF nueva sincroniza cada 5 min).
// Iteracion 3 agrega Sentry issues (CF nueva sincroniza cada 15 min).
//
// SEGURIDAD: todos los strings user-supplied (email, action, entityName) van
// por escapeHtml() antes de innerHTML — mismo patron que el resto del inline.

import {
  actividadDeLaGente,
  estadoGeneral,
  filasDelSistema,
  nombreDeCorreo,
} from './panel-control-textos.js';
import { activarPanelRecomendados, htmlPanelRecomendados } from './recomendados-panel.js';

const _pure = () => (window.__phase0 && window.__phase0.pure) || {};

// escapeHtml del inline (window.escapeHtml). Fallback local si el bundle
// se carga antes que la fn inline (edge case; en runtime siempre esta).
function _escHtml(s) {
  if (typeof window !== 'undefined' && typeof window.escapeHtml === 'function') {
    return window.escapeHtml(s);
  }
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function _isMarianoEmail() {
  const email = ((window.currentUser && window.currentUser.email) || '').toLowerCase();
  return email === 'erbinomariano@gmail.com' || email === 'mariano.erbino@shimano.com.ar';
}

const HEALTH_COLORS = {
  green: '#16a34a',
  yellow: '#f59e0b',
  red: '#dc2626',
  unknown: '#94a3b8',
};

// El punto se dibuja con fondo: como texto quedaba vacío y no se veía el color.
function _healthDot(status) {
  const color = HEALTH_COLORS[status] || HEALTH_COLORS.unknown;
  return (
    '<span style="display:inline-block;flex:none;width:10px;height:10px;border-radius:50%;background:' +
    color +
    '"></span>'
  );
}

function _kpiCard(title, mainText, subText, color) {
  const c = color || '#0f172a';
  return (
    '<div class="pc-card" style="background:var(--bg-elevated);border:1.5px solid var(--border-subtle);border-radius:8px;padding:14px 16px;min-width:200px;flex:1">' +
    '<div style="font-size:10.5px;font-weight:700;color:var(--text-secondary);text-transform:uppercase;letter-spacing:.4px;margin-bottom:6px">' +
    _escHtml(title) +
    '</div>' +
    '<div style="font-size:24px;font-weight:800;color:' +
    c +
    ';margin-bottom:2px">' +
    _escHtml(mainText) +
    '</div>' +
    '<div style="font-size:11px;color:var(--text-muted)">' +
    _escHtml(subText) +
    '</div>' +
    '</div>'
  );
}

function _sectionWrap(title, cardsHtml) {
  return (
    '<div class="pc-section" style="margin-bottom:24px">' +
    '<h3 style="margin:0 0 12px 0;font-size:14px;color:var(--text-primary);font-weight:800;text-transform:uppercase;letter-spacing:.5px">' +
    _escHtml(title) +
    '</h3>' +
    '<div style="display:flex;gap:12px;flex-wrap:wrap">' +
    cardsHtml +
    '</div></div>'
  );
}

const _TITULO =
  'margin:0 0 12px 0;font-size:14px;color:var(--text-primary);font-weight:800;text-transform:uppercase;letter-spacing:.5px';
const _CAJA =
  'border:1px solid var(--border-subtle);border-radius:8px;background:var(--bg-elevated);overflow:hidden';

// Documentos de app_config que pueden no haber llegado al abrir el panel. Se
// piden una sola vez cada uno.
const _DOCS_SISTEMA = {
  FIRESTORE_QUOTA: 'firestore_quota',
  STORAGE_USAGE: 'storage_usage',
  COLLECTIONS_GROWTH: 'collections_growth',
  CF_HEALTH: 'cf_health',
};
const _pedidos = new Set();

function _pedirDocsQueFaltan() {
  if (!window.fbDb) return;
  for (const [global, doc] of Object.entries(_DOCS_SISTEMA)) {
    if (window[global] || _pedidos.has(doc)) continue;
    _pedidos.add(doc);
    window.fbDb
      .collection('app_config')
      .doc(doc)
      .get()
      .then((snap) => {
        if (!snap.exists) return;
        window[global] = snap.data();
        window.renderPanelControl();
      })
      .catch((err) => {
        _pedidos.delete(doc);
        console.warn('[panel-control] no se pudo leer', doc, err);
      });
  }
}

function _renderEstado() {
  const p = _pure();
  const sync =
    window.SYNC_STATUS && p.resumirSincronizaciones
      ? p.resumirSincronizaciones(window.SYNC_STATUS, Date.now()).filas
      : null;
  const gh = p.summarizeGhActionsStatus(window.GH_ACTIONS_STATUS || null);
  const filas = filasDelSistema({
    ahoraMs: Date.now(),
    sap: window.SAP_SL_HEALTH,
    stockIso: window.STOCK_UPDATED_AT,
    errores: window.SENTRY_STATUS,
    // No sap_sync_state.lastRunAt: solo se escribe cuando hay facturas nuevas.
    facturasIso: window.SYNC_STATUS?.syncs?.facturasPlanner?.ultimaOk,
    sincronizaciones: sync && {
      total: sync.length,
      conProblemas: sync.filter((f) => f.salud === 'red').map((f) => f.nombre),
    },
    tareasFallando: gh.criticalWorkflows
      .filter((w) => w.conclusion === 'failure')
      .map((w) => w.name),
  });
  const general = estadoGeneral(filas);
  return (
    '<h3 style="' +
    _TITULO +
    '">¿Está todo funcionando?</h3>' +
    '<div style="' +
    _CAJA +
    '">' +
    '<div style="display:flex;align-items:center;gap:10px;padding:14px 16px;font-size:17px;font-weight:800;color:var(--text-primary)">' +
    _healthDot(general.color) +
    _escHtml(general.texto) +
    '</div>' +
    filas
      .map(
        (f) =>
          '<div style="display:flex;align-items:baseline;gap:10px;padding:9px 16px;border-top:1px solid var(--border-subtle);font-size:13px">' +
          _healthDot(f.color) +
          '<div style="flex:0 0 min(170px,38%);font-weight:600;color:var(--text-primary)">' +
          _escHtml(f.nombre) +
          '</div>' +
          '<div style="flex:1;min-width:0;color:var(--text-secondary)">' +
          _escHtml(f.texto) +
          (f.consejo
            ? '<div style="font-size:12px;color:var(--text-muted);margin-top:2px">' +
              _escHtml(f.consejo) +
              '</div>'
            : '') +
          '</div></div>'
      )
      .join('') +
    '</div>'
  );
}

// `<details>` que conserva si estaba abierto cuando el panel se vuelve a dibujar.
function _desplegable(id, resumen, contenido) {
  const previo = document.getElementById(id);
  return (
    '<details id="' +
    id +
    '"' +
    (previo && previo.open ? ' open' : '') +
    '><summary style="cursor:pointer;padding:11px 16px;font-size:13px;color:var(--text-primary)">' +
    resumen +
    '</summary><div style="padding:0 16px 12px;font-size:12px;color:var(--text-secondary);line-height:1.7">' +
    contenido +
    '</div></details>'
  );
}

function _pendiente(id, titulo, ayuda, cantidad, filas) {
  if (!cantidad) {
    return (
      '<div style="padding:11px 16px;font-size:13px;color:var(--text-muted)">' +
      _escHtml(titulo) +
      ': <b>ninguno</b></div>'
    );
  }
  return _desplegable(
    id,
    _escHtml(titulo) + ': <b>' + cantidad + '</b>',
    '<div style="color:var(--text-muted)">' +
      _escHtml(ayuda) +
      (cantidad > filas.length ? ' Los ' + filas.length + ' más viejos:' : '') +
      '</div>' +
      filas.map((f) => '<div>• ' + _escHtml(f) + '</div>').join('')
  );
}

function _renderParaResolver() {
  const p = _pure();
  const ahora = new Date();
  const pedidos = p.findStuckPendingPedidos(window.globalPedidos, ahora, 7);
  const altas = p.findDeadProvisorios(window.approvedAltasList, ahora, 30);
  return (
    '<div class="pc-section" style="margin-bottom:24px"><h3 style="' +
    _TITULO +
    '">Para resolver</h3><div style="' +
    _CAJA +
    '">' +
    _pendiente(
      'pc-pedidos-viejos',
      'Pedidos sin confirmar hace más de 7 días',
      'Quedaron en Pendientes: hay que confirmarlos o eliminarlos.',
      pedidos.count,
      pedidos.top5.map((x) => x.clientName + ' · ' + x.ageDays + ' días · ' + x.ownerVendor)
    ) +
    '<div style="border-top:1px solid var(--border-subtle)"></div>' +
    _pendiente(
      'pc-altas-viejas',
      'Clientes cargados en la app sin código de SAP hace más de 30 días',
      'Nunca se les puso el código de SAP. A los que ya son clientes hay que cargárselo; los demás se pueden cerrar.',
      altas.count,
      altas.top5.map(
        (x) => x.comercio + ' · ' + x.ageDays + ' días · ' + nombreDeCorreo(x.ownerEmail)
      )
    ) +
    '</div></div>'
  );
}

const _num = (n) => Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 1 });

function _renderDetalleTecnico() {
  const p = _pure();
  const base = p.summarizeFirestoreQuota(window.FIRESTORE_QUOTA || null);
  const archivos = p.summarizeStorageUsage(window.STORAGE_USAGE || null);
  const crece = p.summarizeCollectionsGrowth(window.COLLECTIONS_GROWTH || null);
  const cf = p.summarizeCfHealth(window.CF_HEALTH || null);
  const gh = p.summarizeGhActionsStatus(window.GH_ACTIONS_STATUS || null);
  const sinDatos = 'Sin datos';
  const filas = [
    [
      'Uso de la base de datos',
      base.status === 'ok'
        ? _num(base.reads24h) + ' lecturas y ' + _num(base.writes24h) + ' guardados en 24 horas'
        : sinDatos,
      'Lo gratis son 50.000 lecturas y 20.000 guardados por día. Pasarse no corta nada: se paga la diferencia.',
    ],
    [
      'Espacio de fotos y archivos',
      window.STORAGE_USAGE ? _num(archivos.totalGB) + ' GB' : sinDatos,
      'Lo gratis son 5 GB. Pasarse no corta nada: se paga la diferencia.',
    ],
    [
      'Tamaño de la base de datos',
      window.COLLECTIONS_GROWTH ? _num(crece.totalMB) + ' MB (estimado)' : sinDatos,
      crece.worstCollection ? 'Lo que más creció: ' + crece.worstCollection + '.' : '',
    ],
    [
      'Procesos del servidor',
      cf.status === 'ok' ? _num(cf.totalErrors24h) + ' errores en 24 horas' : sinDatos,
      cf.status === 'error'
        ? /403|permission/i.test(String(cf.errorMessage))
          ? 'A este control le falta un permiso para leer los registros. No quiere decir que los procesos fallen.'
          : 'Este control no se pudo hacer. No quiere decir que los procesos fallen.'
        : cf.topByErrors.length
          ? 'Con más errores: ' +
            cf.topByErrors.map((f) => f.name + ' (' + f.errors24h + ')').join(', ')
          : '',
    ],
    [
      'Tareas programadas',
      window.GH_ACTIONS_STATUS
        ? gh.criticalFailingCount
          ? gh.criticalFailingCount + ' con fallas'
          : 'Ninguna con fallas'
        : sinDatos,
      'Trabajos automáticos importantes: copias, correos y controles.',
    ],
  ];
  return (
    '<div class="pc-section" style="margin-bottom:24px;' +
    _CAJA +
    '">' +
    _desplegable(
      'pc-detalle',
      '<b>Detalle técnico</b> <span style="color:var(--text-muted)">· consumo, espacio y tareas programadas</span>',
      filas
        .map(
          ([nombre, valor, ayuda]) =>
            '<div style="padding:8px 0;border-top:1px solid var(--border-subtle)"><b style="color:var(--text-primary)">' +
            _escHtml(nombre) +
            ':</b> ' +
            _escHtml(valor) +
            (ayuda ? '<div style="color:var(--text-muted)">' + _escHtml(ayuda) + '</div>' : '') +
            '</div>'
        )
        .join('') +
        '<div style="height:16px"></div>' +
        _renderGhActionsDetail() +
        _renderSentryDetail()
    ) +
    '</div>'
  );
}

/**
 * Renderiza tabla de top Sentry issues cuando hay datos.
 */
function _renderSentryDetail() {
  const p = _pure();
  const sentryDoc = window.SENTRY_STATUS || null;
  if (!sentryDoc) return '';
  const s = p.summarizeSentryStatus ? p.summarizeSentryStatus(sentryDoc) : null;
  if (!s) return '';

  // Si esta not_configured o error, mostrar banner con el mensaje.
  if (s.status === 'not_configured' || s.status === 'error') {
    const bannerColor = s.status === 'error' ? '#fef2f2' : '#f8fafc';
    const borderColor = s.status === 'error' ? '#fecaca' : '#e2e8f0';
    const textColor = s.status === 'error' ? '#991b1b' : '#475569';
    return (
      '<div class="pc-section" style="margin-bottom:24px">' +
      '<h3 style="margin:0 0 12px 0;font-size:14px;color:var(--text-primary);font-weight:800;text-transform:uppercase;letter-spacing:.5px">Sentry</h3>' +
      '<div style="background:' +
      bannerColor +
      ';border:1px solid ' +
      borderColor +
      ';border-radius:6px;padding:12px 16px;font-size:12px;color:' +
      textColor +
      '">' +
      '<b>' +
      (s.status === 'error' ? 'Sync Error' : 'No configurado') +
      '</b><br>' +
      _escHtml(s.errorMessage || '') +
      '</div></div>'
    );
  }
  if (s.status !== 'ok' || !s.recentIssues.length) return '';

  let html =
    '<div class="pc-section" style="margin-bottom:24px">' +
    '<h3 style="margin:0 0 12px 0;font-size:14px;color:var(--text-primary);font-weight:800;text-transform:uppercase;letter-spacing:.5px">Errores de la app sin resolver</h3>' +
    '<div style="border:1px solid var(--border-subtle);border-radius:6px;overflow:hidden">' +
    '<table style="width:100%;border-collapse:collapse;font-size:11px">' +
    '<thead><tr style="background:var(--bg-muted)">' +
    '<th style="text-align:left;padding:6px 8px;font-weight:700;color:var(--text-secondary)">Nivel</th>' +
    '<th style="text-align:left;padding:6px 8px;font-weight:700;color:var(--text-secondary)">Qué falló</th>' +
    '<th style="text-align:left;padding:6px 8px;font-weight:700;color:var(--text-secondary)">Veces</th>' +
    '<th style="text-align:left;padding:6px 8px;font-weight:700;color:var(--text-secondary)">Usuarios</th>' +
    '<th style="text-align:left;padding:6px 8px;font-weight:700;color:var(--text-secondary)">Última vez</th>' +
    '<th style="text-align:left;padding:6px 8px;font-weight:700;color:var(--text-secondary)">Ver</th>' +
    '</tr></thead><tbody>';
  for (const it of s.recentIssues) {
    const lvl = String(it.level || 'unknown').toLowerCase();
    let lvlColor = HEALTH_COLORS.unknown;
    if (lvl === 'error' || lvl === 'fatal') lvlColor = HEALTH_COLORS.red;
    else if (lvl === 'warning') lvlColor = HEALTH_COLORS.yellow;
    else if (lvl === 'info') lvlColor = HEALTH_COLORS.green;
    const ageLabel = p.formatAgeLabel ? p.formatAgeLabel(it.lastSeen) : '-';
    const urlHtml = it.permalink
      ? '<a href="' +
        _escHtml(it.permalink) +
        '" target="_blank" rel="noopener" style="color:#1e40af;text-decoration:underline">' +
        _escHtml(it.shortId || 'ver') +
        '</a>'
      : '-';
    html +=
      '<tr style="border-top:1px solid #f1f5f9">' +
      '<td style="padding:5px 8px;color:' +
      lvlColor +
      ';font-weight:700;text-transform:uppercase">' +
      _escHtml(lvl) +
      '</td>' +
      '<td style="padding:5px 8px;color:var(--text-primary);font-weight:500;max-width:400px">' +
      _escHtml(it.title || '-') +
      '</td>' +
      '<td style="padding:5px 8px;color:var(--text-muted)">' +
      it.count +
      '</td>' +
      '<td style="padding:5px 8px;color:var(--text-muted)">' +
      it.userCount +
      '</td>' +
      '<td style="padding:5px 8px;color:var(--text-muted)">' +
      _escHtml(ageLabel) +
      '</td>' +
      '<td style="padding:5px 8px">' +
      urlHtml +
      '</td>' +
      '</tr>';
  }
  html += '</tbody></table></div></div>';
  return html;
}

/**
 * Renderiza detalle de workflows criticos como lista debajo del panel principal.
 * Solo se muestra si hay al menos 1 workflow con datos.
 */
function _renderGhActionsDetail() {
  const p = _pure();
  const ghDoc = window.GH_ACTIONS_STATUS || null;
  if (!ghDoc || !ghDoc.workflows) return '';
  const gh = p.summarizeGhActionsStatus ? p.summarizeGhActionsStatus(ghDoc) : null;
  if (!gh || !gh.criticalWorkflows.length) return '';

  let html =
    '<div class="pc-section" style="margin-bottom:24px">' +
    '<h3 style="margin:0 0 12px 0;font-size:14px;color:var(--text-primary);font-weight:800;text-transform:uppercase;letter-spacing:.5px">Tareas programadas</h3>' +
    '<div style="border:1px solid var(--border-subtle);border-radius:6px;overflow:hidden">' +
    '<table style="width:100%;border-collapse:collapse;font-size:11px">' +
    '<thead><tr style="background:var(--bg-muted)">' +
    '<th style="text-align:left;padding:6px 8px;font-weight:700;color:var(--text-secondary)">Tarea</th>' +
    '<th style="text-align:left;padding:6px 8px;font-weight:700;color:var(--text-secondary)">Estado</th>' +
    '<th style="text-align:left;padding:6px 8px;font-weight:700;color:var(--text-secondary)">Última vez</th>' +
    '<th style="text-align:left;padding:6px 8px;font-weight:700;color:var(--text-secondary)">Fallos recientes</th>' +
    '<th style="text-align:left;padding:6px 8px;font-weight:700;color:var(--text-secondary)">Ver</th>' +
    '</tr></thead><tbody>';
  for (const w of gh.criticalWorkflows) {
    let statusColor = HEALTH_COLORS.green;
    let statusLabel = 'OK';
    if (w.conclusion === 'failure') {
      statusColor = HEALTH_COLORS.red;
      statusLabel = 'Falló';
    } else if (w.status === 'in_progress' || w.status === 'queued') {
      statusColor = HEALTH_COLORS.yellow;
      statusLabel = 'En curso';
    } else if (w.conclusion) {
      statusLabel = w.conclusion === 'success' ? 'Bien' : 'Cancelada u omitida';
    }
    const ageLabel = p.formatAgeLabel ? p.formatAgeLabel(w.lastRunAt) : '-';
    const urlHtml = w.url
      ? '<a href="' +
        _escHtml(w.url) +
        '" target="_blank" rel="noopener" style="color:#1e40af;text-decoration:underline">ver</a>'
      : '-';
    html +=
      '<tr style="border-top:1px solid #f1f5f9">' +
      '<td style="padding:5px 8px;color:var(--text-primary);font-weight:600">' +
      _escHtml(w.name) +
      '</td>' +
      '<td style="padding:5px 8px"><span style="color:' +
      statusColor +
      ';font-weight:800">' +
      _escHtml(statusLabel) +
      '</span></td>' +
      '<td style="padding:5px 8px;color:var(--text-muted)">' +
      _escHtml(ageLabel) +
      '</td>' +
      '<td style="padding:5px 8px;color:' +
      (w.recentFailures > 5 ? '#dc2626' : w.recentFailures > 0 ? '#d97706' : '#64748b') +
      ';font-weight:' +
      (w.recentFailures > 0 ? '700' : '400') +
      '">' +
      w.recentFailures +
      ' de las últimas 20</td>' +
      '<td style="padding:5px 8px">' +
      urlHtml +
      '</td>' +
      '</tr>';
  }
  html += '</tbody></table></div></div>';
  return html;
}

function _renderPedidosSection() {
  const p = _pure();
  const gp = Array.isArray(window.globalPedidos) ? window.globalPedidos : [];
  const br = p.computePedidosBreakdown
    ? p.computePedidosBreakdown(gp)
    : {
        total: 0,
        borrador: 0,
        pending: 0,
        confirmed: 0,
        withTransferSap: 0,
        viaAppOnly: 0,
        closed: 0,
      };
  return _sectionWrap(
    'Pedidos',
    _kpiCard(
      'Total abiertos',
      String(br.total - br.closed),
      br.closed + ' cerrados historicos',
      '#0f172a'
    ) +
      _kpiCard(
        'En Pendientes',
        String(br.pending),
        'stage=pending, sin CONFIRMAR DEFINITIVO',
        '#d97706'
      ) +
      _kpiCard('Confirmados', String(br.confirmed), 'stage=confirmed', '#166534') +
      _kpiCard(
        'Con SQ en SAP',
        String(br.withTransferSap - br.viaAppOnly),
        'transferidoSAP.via=service_layer_auto',
        '#1e40af'
      ) +
      _kpiCard(
        '100% BO (app_only)',
        String(br.viaAppOnly),
        'sin SQ en SAP, solo backorder app',
        '#c2410c'
      )
  );
}

function _renderBackorderSection() {
  const p = _pure();
  const sapBo = window.STOCK_BACKORDER || {};
  const appBo = window.STOCK_BACKORDER_APP || {};
  const t = p.computeBackorderTotals
    ? p.computeBackorderTotals(sapBo, appBo)
    : { sapQtyTotal: 0, sapSkuCount: 0, appQtyTotal: 0, appSkuCount: 0 };
  const gp = Array.isArray(window.globalPedidos) ? window.globalPedidos : [];
  const overlap = p.computeStrictOverlap
    ? p.computeStrictOverlap(gp)
    : { strictDupsCount: 0, strictDupsPedidoIds: [] };
  const overlapColor = overlap.strictDupsCount > 0 ? '#dc2626' : '#16a34a';
  return _sectionWrap(
    'Backorder',
    _kpiCard(
      'SAP-source',
      String(Math.round(t.sapQtyTotal || 0)) + 'u',
      (t.sapSkuCount || 0) + ' SKUs unicos',
      '#1e40af'
    ) +
      _kpiCard(
        'APP-source',
        String(Math.round(t.appQtyTotal || 0)) + 'u',
        (t.appSkuCount || 0) + ' SKUs unicos',
        '#7c3aed'
      ) +
      _kpiCard(
        'Duplicaciones STRICT',
        String(overlap.strictDupsCount),
        overlap.strictDupsCount === 0 ? 'invariante OK' : 'PEDIDOS afectados',
        overlapColor
      )
  );
}

function _renderActividad() {
  const clientes = {};
  for (const ped of Array.isArray(window.globalPedidos) ? window.globalPedidos : []) {
    const id = ped && (ped._fsId || ped.id);
    if (id && ped.clientName) clientes[id] = ped.clientName;
  }
  const filas = actividadDeLaGente(
    window.opsLogCache,
    clientes,
    window.currentUser && window.currentUser.email
  );
  return (
    '<div class="pc-section" style="margin-bottom:24px"><h3 style="' +
    _TITULO +
    '">Qué hizo la gente (últimas 24 horas)</h3>' +
    '<div style="' +
    _CAJA +
    ';max-height:320px;overflow:auto">' +
    (filas.length
      ? filas
          .map(
            (f, i) =>
              '<div style="display:flex;gap:12px;padding:8px 16px;font-size:13px;' +
              (i ? 'border-top:1px solid var(--border-subtle)' : '') +
              '"><div style="flex:0 0 84px;color:var(--text-muted);white-space:nowrap">' +
              _escHtml(f.dia + ' ' + f.hora) +
              '</div><div style="flex:1;min-width:0;color:var(--text-secondary)"><b style="color:var(--text-primary)">' +
              _escHtml(f.quien) +
              '</b> ' +
              (f.problema
                ? '<span style="color:' + HEALTH_COLORS.red + ';font-weight:600">'
                : '<span>') +
              _escHtml(f.texto) +
              '</span>' +
              (f.veces > 1 ? ' (' + f.veces + ' veces)' : '') +
              '</div></div>'
          )
          .join('')
      : '<div style="padding:12px 16px;font-size:13px;color:var(--text-muted)">Nadie registró acciones en las últimas 24 horas.</div>') +
    '</div></div>'
  );
}

// Escucha el estado solo mientras el panel está abierto: hay una sincronización
// por minuto y no tiene sentido leerla con el panel cerrado.
let _unsubSyncStatus = null;

function _escucharSyncStatus() {
  if (_unsubSyncStatus || typeof fbDb === 'undefined' || !fbDb) return;
  _unsubSyncStatus = fbDb
    .collection('app_config')
    .doc('sync_status')
    .onSnapshot(
      (snap) => {
        window.SYNC_STATUS = snap.exists ? snap.data() : null;
        const el = document.getElementById('pc-sync-status');
        if (el) el.innerHTML = _renderSyncStatus();
        const estado = document.getElementById('pc-estado');
        if (estado) estado.innerHTML = _renderEstado();
      },
      (err) => {
        console.warn('sync_status listener', err);
        _unsubSyncStatus = null;
      }
    );
}

function _renderSyncStatus() {
  const p = _pure();
  if (!p.resumirSincronizaciones) return '';
  const { filas, conProblemas } = p.resumirSincronizaciones(window.SYNC_STATUS, Date.now());
  const th = (t) =>
    '<th style="text-align:left;padding:6px 8px;font-weight:700;color:var(--text-secondary)">' +
    t +
    '</th>';
  const td = (t, extra) =>
    '<td style="padding:5px 8px;color:var(--text-muted);' + (extra || '') + '">' + t + '</td>';
  const cuerpo = filas
    .map((f) => {
      const fecha = f.ultimaOk
        ? new Date(f.ultimaOk).toLocaleString('es-AR', {
            day: '2-digit',
            month: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }) +
          ' (' +
          p.formatAgeLabel(f.ultimaOk) +
          ')'
        : '-';
      const color = HEALTH_COLORS[f.salud];
      return (
        '<tr style="border-top:1px solid var(--border-subtle)">' +
        td(_escHtml(f.nombre), 'color:var(--text-primary);font-weight:600') +
        td(_escHtml(f.ruta), 'white-space:nowrap') +
        td(_escHtml(f.texto), 'white-space:nowrap;font-weight:800;color:' + color) +
        td(_escHtml(fecha), 'white-space:nowrap') +
        td(_escHtml(f.frecuencia), 'white-space:nowrap') +
        td(f.duracionMs == null ? '-' : (f.duracionMs / 1000).toFixed(1) + ' s') +
        td(_escHtml(f.detalle)) +
        '</tr>'
      );
    })
    .join('');
  return (
    '<h3 style="margin:0 0 12px 0;font-size:14px;color:var(--text-primary);font-weight:800;text-transform:uppercase;letter-spacing:.5px">Sincronizaciones' +
    (conProblemas
      ? ' <span style="color:' + HEALTH_COLORS.red + '">· ' + conProblemas + ' con problemas</span>'
      : '') +
    '</h3>' +
    '<div style="border:1px solid var(--border-subtle);border-radius:6px;overflow-x:auto">' +
    '<table style="width:100%;border-collapse:collapse;font-size:11px">' +
    '<thead><tr style="background:var(--bg-muted)">' +
    ['Qué', 'Recorrido', 'Estado', 'Última correcta', 'Frecuencia', 'Duración', 'Detalle']
      .map(th)
      .join('') +
    '</tr></thead><tbody>' +
    cuerpo +
    '</tbody></table></div>'
  );
}

window.openPanelControl = function () {
  const p = _pure();
  const canView =
    p.canViewPanel && p.canViewPanel(window.currentUser || null, window.userRole || null);
  if (!canView) {
    alert('Panel de Control: no autorizado.');
    return;
  }
  const modal = document.getElementById('panel-control-modal');
  if (!modal) return;
  modal.classList.add('open');
  window.renderPanelControl();
  _escucharSyncStatus();
};

window.closePanelControl = function () {
  const modal = document.getElementById('panel-control-modal');
  if (modal) modal.classList.remove('open');
  if (_unsubSyncStatus) _unsubSyncStatus();
  _unsubSyncStatus = null;
};

window.renderPanelControl = function () {
  const body = document.getElementById('panel-control-body');
  if (!body) return;
  _pedirDocsQueFaltan();
  let html = '<div style="padding:16px 20px">';
  html +=
    '<div id="pc-estado" class="pc-section" style="margin-bottom:24px">' +
    _renderEstado() +
    '</div>';
  html += _renderParaResolver();
  html += _renderActividad();
  html +=
    '<div id="pc-sync-status" class="pc-section" style="margin-bottom:24px">' +
    _renderSyncStatus() +
    '</div>';
  html += _renderPedidosSection();
  html += _renderBackorderSection();
  html += _renderDetalleTecnico();
  if (_isMarianoEmail()) {
    html += _renderFeaturesExperimentalesSection();
  }
  html +=
    '<div style="text-align:right;font-size:10.5px;color:var(--text-muted);margin-top:8px">Datos de las ' +
    _escHtml(new Date().toLocaleTimeString('es-AR')) +
    ' · tocá "Refrescar" para actualizar</div>';
  html += '</div>';
  body.innerHTML = html;
  if (_isMarianoEmail()) {
    _hydrateDep12FlagToggle();
    activarPanelRecomendados({ db: window.fbDb, vendedores: VENDORS });
  }
};

// === v1562 reparto-dep12 §E4.1: Features experimentales =====================

function _renderFeaturesExperimentalesSection() {
  let out =
    '<div style="margin-top:20px;padding-top:16px;border-top:1.5px solid var(--border-subtle)">';
  out +=
    '<div style="font-size:11px;font-weight:700;color:var(--text-secondary);text-transform:uppercase;letter-spacing:.5px;margin-bottom:10px">Features experimentales</div>';
  out +=
    '<div class="pc-card" style="background:var(--bg-elevated);border:1.5px solid var(--border-subtle);border-radius:8px;padding:14px 16px">';
  out +=
    '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap">';
  out += '<div style="flex:1;min-width:260px">';
  out +=
    '<div style="font-size:13px;font-weight:700;color:var(--text-primary);margin-bottom:4px">Reparto desde depósito en tránsito</div>';
  out +=
    '<div style="font-size:11px;color:var(--text-muted);line-height:1.5">Las unidades que cruzan Uruguay (~7 días) se reservan automáticamente a clientes con back order. Afecta el flujo real de producción: usarlo con criterio.</div>';
  out += '</div>';
  out +=
    '<button id="dep12-flag-toggle" class="btn-zonas" data-enabled="false" data-loading="true">Cargando…</button>';
  out += `</div></div>${htmlPanelRecomendados()}</div>`;
  return out;
}

async function _hydrateDep12FlagToggle() {
  const btn = document.getElementById('dep12-flag-toggle');
  if (!btn) return;
  let enabled = false;
  try {
    const doc = await window.fbDb.doc('app_config/feature_flags').get();
    enabled = Boolean(doc.exists && doc.data() && doc.data().dep12_reparto_enabled);
  } catch (e) {
    console.warn('[panel-control] dep12_flag read fail', e);
    btn.textContent = 'No se pudo leer el estado';
    btn.dataset.loading = 'false';
    btn.disabled = true;
    return;
  }
  window._dep12FlagCached = enabled === true;
  _updateDep12FlagButton(btn, enabled);
  btn.onclick = () => _handleDep12FlagToggle(btn, enabled);
}

function _updateDep12FlagButton(btn, enabled) {
  btn.dataset.enabled = String(enabled);
  btn.dataset.loading = 'false';
  btn.disabled = false;
  btn.textContent = enabled ? 'Activado · tocá para apagar' : 'Apagado · tocá para activar';
}

async function _handleDep12FlagToggle(btn, currentEnabled) {
  const next = !currentEnabled;
  const msg = next
    ? '¿Activar reparto desde tránsito? Las unidades cruzando Uruguay van a empezar a reservarse automáticamente a clientes con back order. Afecta producción.'
    : '¿Apagar reparto desde tránsito? Las unidades en tránsito dejan de reservarse automáticamente a clientes con back order.';
  if (!window.confirm(msg)) return;
  btn.disabled = true;
  btn.textContent = next ? 'Activando…' : 'Apagando…';
  try {
    const user = window.currentUser || {};
    await window.fbDb.doc('app_config/feature_flags').set(
      {
        dep12_reparto_enabled: next,
        dep12FlagChangedAt: new Date().toISOString(),
        dep12FlagChangedBy: user.email || user.uid || 'unknown',
      },
      { merge: true }
    );
    window._dep12FlagCached = next === true;
    _updateDep12FlagButton(btn, next);
    btn.onclick = () => _handleDep12FlagToggle(btn, next);
  } catch (e) {
    console.error('[panel-control] dep12_flag write fail', e);
    window.alert('No se pudo guardar el cambio. Volvé a intentar; si sigue, avisale a Mariano.');
    _updateDep12FlagButton(btn, currentEnabled);
    btn.onclick = () => _handleDep12FlagToggle(btn, currentEnabled);
  }
}
