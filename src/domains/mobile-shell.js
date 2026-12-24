// Base de la versión para celular (<= 768px): Inicio, barra inferior y
// secciones a pantalla completa. En computadora no se ve ni cambia nada.
//
// Cada acceso reutiliza un botón que ya existe ("origen"): hereda su permiso y
// su contador, y al tocarlo hace clic en él. Así los permisos tienen una sola
// fuente (applyRolePermissions) y no hay que replicarlos acá.
// Estilos: styles/mobile.css.

import { etiquetaStock } from '../pure/stock-label.js';
import { prepararPlanner } from './mobile-planner.js';

const MOVIL = '(max-width: 768px)';

/** @type {Record<string, string>} */
const TRAZOS = {
  pedido: 'M7 4h10v16H7zM10 9h4M10 13h4',
  buscar: 'M11 5a6 6 0 100 12 6 6 0 000-12zM16 16l4 4',
  lugar: 'M12 21s7-6 7-11a7 7 0 10-14 0c0 5 7 11 7 11zM12 10h.01',
  ticket: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  tablero: 'M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v11h-4z',
  caja: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',
  reloj: 'M12 4a8 8 0 100 16 8 8 0 000-16zM12 8v4l3 2',
  gente: 'M9 11a3 3 0 100-6 3 3 0 000 6zM3 19c0-4 12-4 12 0M16 5a3 3 0 010 6M18 14c2 1 3 2 3 5',
  grafico: 'M4 4v16h16M8 15l3-4 3 3 5-7',
  campana: 'M6 16V11a6 6 0 1112 0v5l2 2H4zM10 21h4',
  mapa: 'M4 6l5-2 6 2 5-2v14l-5 2-6-2-5 2zM9 4v14M15 6v14',
  bajar: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  ajustes: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  estrella: 'M12 4l2.4 5 5.6.7-4.1 3.8 1.1 5.5-5-2.8-5 2.8 1.1-5.5L4 9.7 9.6 9z',
  camion: 'M3 7h11v9H3zM14 10h4l3 3v3h-7M6 19h3M16 19h3',
  flecha: 'M9 6l6 6-6 6',
  volver: 'M15 5l-7 7 7 7',
};

/**
 * @typedef {object} Acceso
 * @property {string} texto
 * @property {string} icono
 * @property {string} color
 * @property {string} [detalle]
 * @property {string} [origen] Selector del botón existente: define permiso y acción.
 * @property {string} [accion] Función global, cuando no alcanza con el clic en el origen.
 * @property {string} [arg]
 * @property {string} [contador] Selector del contador ya existente.
 */

/**
 * @param {string} texto
 * @param {string} icono
 * @param {string} color
 * @param {Partial<Acceso>} resto
 * @returns {Acceso}
 */
const acceso = (texto, icono, color, resto) => ({ texto, icono, color, ...resto });

/** @type {Record<string, Acceso>} */
export const ACCESOS = {
  tomarPedido: acceso('Tomar pedido', 'pedido', 'azul', { accion: 'openPedidoClientePicker' }),
  consultarStock: acceso('Consultar stock', 'buscar', 'verde', {
    accion: 'openProductMasterModal',
  }),
  cargarVisita: acceso('Cargar visita', 'lugar', 'naranja', {
    accion: 'openVisitaChoice',
    arg: 'visita',
  }),
  rendirGasto: acceso('Rendir gasto', 'ticket', 'violeta', {
    accion: 'mvRendirGasto',
    origen: '#rendiciones-top-btn',
  }),

  planner: acceso('Planner', 'tablero', 'azul', {
    detalle: 'En qué etapa está cada pedido',
    origen: '#planner-header-btn',
  }),
  enEspera: acceso('Pedidos en espera', 'reloj', 'naranja', {
    detalle: 'Cargados, sin confirmar',
    origen: '#waitlist-btn',
    accion: 'mvVerPedidos',
    arg: 'espera',
    contador: '#waitlist-btn-count',
  }),
  enviados: acceso('Enviados', 'pedido', 'azul', {
    detalle: 'Pedidos confirmados',
    origen: '#pedidos-btn',
    accion: 'mvVerPedidos',
    arg: 'confirmados',
  }),
  recomendados: acceso('Pedidos recomendados', 'estrella', 'verde', {
    detalle: 'Qué ofrecerle hoy a cada cliente',
    origen: '#pedidos-recomendados-btn',
  }),
  planDemanda: acceso('Plan de demanda', 'grafico', 'azul', {
    detalle: 'Cuánto querés tener disponible para vender',
    origen: '#plan-demanda-btn',
  }),
  deposito: acceso('Depósito', 'camion', 'gris', {
    detalle: 'En preparación o despachados',
    origen: '#deposito-home-btn',
  }),

  asignado: acceso('Stock asignado', 'caja', 'verde', {
    detalle: 'Mercadería reservada para clientes',
    origen: '#asignacion-backorder-btn',
    contador: '#asignacion-backorder-btn-count',
  }),
  backorder: acceso('Backorder', 'reloj', 'naranja', {
    detalle: 'Pedido, todavía sin stock',
    origen: '#backorders-btn',
    contador: '#backorders-btn-count',
  }),

  clientes: acceso('Clientes', 'gente', 'azul', { origen: '#clientes-top-btn' }),
  cartera: acceso('Cartera', 'grafico', 'violeta', {
    detalle: 'Seguimiento de visitas y contactos',
    origen: '#seguimiento-btn',
  }),
  master: acceso('Master Clientes', 'gente', 'verde', { origen: '#master-cli-btn' }),
  alta: acceso('Alta de clientes', 'gente', 'gris', { origen: '#alta-cli-top-btn' }),

  dashboard: acceso('Dashboard', 'grafico', 'azul', { origen: '#dashboard-btn' }),
  ventas: acceso('Dashboard de Ventas', 'grafico', 'verde', { origen: '#dashboard-ventas-btn' }),
  rendiciones: acceso('Rendiciones', 'ticket', 'violeta', {
    origen: '#rendiciones-top-btn',
    contador: '#tab-rend-count-btn',
  }),
  contacto: acceso('Registrar contacto', 'lugar', 'naranja', {
    accion: 'openVisitaChoice',
    arg: 'contacto',
  }),
  notificaciones: acceso('Notificaciones', 'campana', 'rojo', {
    origen: '#tab-notif',
    contador: '#tab-notif-count',
  }),
  rutas: acceso('Rutas', 'mapa', 'verde', { origen: '[data-drawer-action="rutas"]' }),
  localidades: acceso('Localidades', 'lugar', 'verde', { accion: 'setTab', arg: 'locs' }),
  campanias: acceso('Campañas activas', 'estrella', 'naranja', { origen: '#mis-camps-btn' }),
  exportar: acceso('Exportar a Excel', 'bajar', 'gris', {
    origen: '.controls-right-group .btn-export',
  }),

  forecast: acceso('Forecast', 'grafico', 'gris', { origen: '#forecast-btn' }),
  targets: acceso('Targets', 'ajustes', 'gris', { origen: '#targets-btn' }),
  targetAltas: acceso('Target Altas', 'ajustes', 'gris', { origen: '#target-altas-header-btn' }),
  campaniasAdmin: acceso('Gestión de campañas', 'ajustes', 'gris', { origen: '#campaigns-btn' }),
  sap: acceso('SAP', 'ajustes', 'gris', { origen: '#sap-btn' }),
  usuarios: acceso('Usuarios', 'gente', 'gris', { origen: '#admin-btn' }),
  analisis: acceso('Exportar para análisis', 'bajar', 'gris', { origen: '#analisis-btn' }),
  panel: acceso('Panel de Control', 'ajustes', 'gris', { origen: '#panel-control-btn' }),
  meli: acceso('Mercado Libre', 'ajustes', 'gris', { origen: '#meli-header-btn' }),
  reclamos: acceso('App Reclamos', 'ajustes', 'gris', { origen: '#reclamos-header-btn' }),
};

const ATAJOS = ['tomarPedido', 'consultarStock', 'cargarVisita', 'rendirGasto'];

/** @type {Array<{ titulo: string, ids: string[] }>} */
const GRUPOS_INICIO = [
  {
    titulo: 'Para revisar',
    ids: ['recomendados', 'planDemanda', 'planner', 'enEspera', 'asignado', 'backorder', 'cartera'],
  },
  {
    titulo: 'Todas las secciones',
    ids: [
      'enviados',
      'clientes',
      'master',
      'dashboard',
      'ventas',
      'rendiciones',
      'contacto',
      'notificaciones',
      'rutas',
      'localidades',
      'alta',
      'campanias',
      'deposito',
      'exportar',
    ],
  },
  {
    titulo: 'Herramientas',
    ids: [
      'targets',
      'targetAltas',
      'campaniasAdmin',
      'forecast',
      'sap',
      'usuarios',
      'analisis',
      'panel',
      'meli',
      'reclamos',
    ],
  },
];

/**
 * Páginas propias de la barra inferior. "Clientes" usa la pestaña de siempre.
 * @type {Record<string, { titulo: string, principal: string, ids: string[] }>}
 */
const PAGINAS = {
  pedidos: {
    titulo: 'Pedidos',
    principal: 'tomarPedido',
    ids: ['enEspera', 'enviados', 'planner', 'deposito'],
  },
  stock: { titulo: 'Stock', principal: 'consultarStock', ids: ['asignado', 'backorder'] },
};

/** @type {Record<string, string>} */
const TITULOS = {
  locs: 'Localidades',
  pedidos: 'Pedidos',
  rutas: 'Rutas',
  rendiciones: 'Rendiciones',
  altacli: 'Alta de clientes',
  notif: 'Notificaciones',
  planner: 'Planner',
};

/** @param {string} t */
const esc = (t) =>
  t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** @param {string} nombre @param {number} [lado] */
const icono = (nombre, lado = 22) =>
  `<svg width="${lado}" height="${lado}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${TRAZOS[nombre]}"/></svg>`;

/** @param {string} sel */
const textoDe = (sel) => (document.querySelector(sel)?.textContent || '').trim();

/**
 * Un acceso se ve si su botón de origen está permitido para este usuario. Se
 * mira el botón y no sus contenedores: en el celular esos están ocultos.
 * @param {Acceso} a
 */
export function accesoPermitido(a) {
  if (!a.origen) return true;
  const el = document.querySelector(a.origen);
  return !!el && getComputedStyle(el).display !== 'none';
}

/** @param {string[]} ids */
const permitidos = (ids) => ids.filter((id) => accesoPermitido(ACCESOS[id]));

/** @param {Acceso} a */
function cantidad(a) {
  const n = a.contador ? Number.parseInt(textoDe(a.contador).replace(/\D/g, ''), 10) : 0;
  return n > 0 ? n : 0;
}

/** @param {string} id */
function fila(id) {
  const a = ACCESOS[id];
  const n = cantidad(a);
  const detalle = a.detalle ? `<small>${esc(a.detalle)}</small>` : '';
  const numero = n ? `<span class="m-num">${n}</span>` : '';
  return `<button type="button" class="m-fila" data-m-acceso="${id}"><span class="m-ico m-${a.color}">${icono(a.icono, 20)}</span><span class="m-txt"><b>${esc(a.texto)}</b>${detalle}</span>${numero}<span class="m-ir">${icono('flecha', 18)}</span></button>`;
}

/** @param {string} titulo @param {string[]} ids */
function grupo(titulo, ids) {
  const visibles = permitidos(ids);
  if (!visibles.length) return '';
  return `${titulo ? `<h2>${esc(titulo)}</h2>` : ''}<div class="m-lista">${visibles.map(fila).join('')}</div>`;
}

function htmlCampana() {
  if (!accesoPermitido(ACCESOS.notificaciones)) return '';
  const n = cantidad(ACCESOS.notificaciones);
  return `<button type="button" class="m-redondo" data-m-acceso="notificaciones" aria-label="Notificaciones${n ? `: ${n}` : ''}">${icono('campana')}${n ? `<span class="m-num">${n}</span>` : ''}</button>`;
}

/**
 * "Stock en vivo" solo con la sincronización al día; si se atrasa queda el
 * aviso original con su antigüedad.
 * @param {string} texto
 */
export function textoStock(texto) {
  return texto.replace(/^Stock actualizado /, 'Stock en vivo · ');
}

/** Estado del stock: los vendedores y quien ya lo veía en el encabezado. */
function htmlSap() {
  const chips = document.getElementById('header-badge');
  const sap = document.getElementById('sap-health-badge');
  if (!chips || !sap) return '';
  const vendedor = document.body.matches('.m-vde, .is-pachi-restricted');
  if (!vendedor && chips.classList.contains('hdr-badge-hidden')) return '';
  return `<p class="m-sap"><span class="${esc(sap.className)}"><span class="dot"></span>${esc(textoStock(textoDe('#sap-health-label')))}</span></p>`;
}

function htmlInicio() {
  const atajos = permitidos(ATAJOS)
    .map((id) => {
      const a = ACCESOS[id];
      return `<button type="button" data-m-acceso="${id}"><span class="m-ico m-${a.color}">${icono(a.icono)}</span>${esc(a.texto)}</button>`;
    })
    .join('');
  return `<div class="m-barra"><img src="Shimano-Logo.png" alt="Shimano" class="m-logo">${htmlCampana()}</div><h1>Inicio</h1>${htmlSap()}<div class="m-atajos">${atajos}</div>${GRUPOS_INICIO.map((g) => grupo(g.titulo, g.ids)).join('')}<h2>Mi cuenta</h2><div class="m-lista"><button type="button" class="m-fila" data-m-cuenta="actualizar"><span class="m-txt"><b>Actualizar la app</b></span></button><button type="button" class="m-fila m-salir" data-m-cuenta="salir"><span class="m-txt"><b>Cerrar sesión</b></span></button></div><p class="m-pie">${esc(textoDe('#user-email'))}<br>${esc(textoDe('#app-version-badge'))}</p>`;
}

/** @param {string} vista */
function htmlVista(vista) {
  if (vista === 'inicio') return htmlInicio();
  const p = PAGINAS[vista];
  if (p) {
    const a = ACCESOS[p.principal];
    return `<h1>${esc(p.titulo)}</h1><button type="button" class="m-principal" data-m-acceso="${p.principal}">${icono(a.icono)}${esc(a.texto)}</button>${grupo('', p.ids)}`;
  }
  if (vista === 'tab:clients') {
    const chips = permitidos(['cartera', 'master', 'alta'])
      .map((id) => `<button type="button" data-m-acceso="${id}">${esc(ACCESOS[id].texto)}</button>`)
      .join('');
    return `<h1>Clientes</h1><div class="m-chips">${chips}</div>`;
  }
  return `<div class="m-barra"><button type="button" class="m-volver" data-m-volver>${icono('volver')}Inicio</button></div><h1>${esc(TITULOS[vista.slice(4)] || '')}</h1>`;
}

let vistaActual = 'inicio';
let usuario = '';

const esMovil = () => window.matchMedia(MOVIL).matches;

/** Pestaña que quedó visible: setTab puede redirigir según el usuario. */
function pestanaVisible() {
  for (const e of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.tab-pane'))) {
    if (e.style.display !== 'none') return e.id.replace('pane-', '');
  }
  return 'locs';
}

let htmlPintado = '';

function pintar() {
  const caja = document.getElementById('m-shell');
  if (!caja) return;
  const html = htmlVista(vistaActual);
  if (html !== htmlPintado) {
    caja.innerHTML = html;
    htmlPintado = html;
  }
  const tab = vistaActual.startsWith('tab:') ? vistaActual.slice(4) : '';
  document.body.dataset.mVista = tab ? 'pestana' : vistaActual;
  document.body.dataset.mPestana = tab;
  const slot = tab === 'clients' ? 'clientes' : vistaActual;
  for (const b of /** @type {NodeListOf<HTMLElement>} */ (
    document.querySelectorAll('#mobile-bottom-nav [data-mnav-slot]')
  )) {
    const activo = b.dataset.mnavSlot === slot;
    b.classList.toggle('active', activo);
    if (activo) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
}

/**
 * @param {string} vista
 * @param {{ historial?: boolean }} [op]
 */
function mostrar(vista, { historial = true } = {}) {
  const cambia = vista !== vistaActual;
  if (cambia && historial && esMovil()) {
    // "Atrás" del teléfono vuelve a Inicio en vez de cerrar la app.
    if (vistaActual === 'inicio') history.pushState({ mVista: vista }, '');
    else history.replaceState({ mVista: vista }, '');
  }
  vistaActual = vista;
  pintar();
  if (cambia && esMovil()) window.scrollTo(0, 0);
}

/**
 * Botón de la barra inferior.
 * @param {string} slot
 */
export function mvIr(slot) {
  if (slot === 'clientes') {
    /** @type {any} */ (window).setTab('clients');
    return;
  }
  if (slot === 'inicio' && vistaActual !== 'inicio' && history.state?.mVista) {
    history.back(); // popstate muestra Inicio
    return;
  }
  if (slot === vistaActual) window.scrollTo(0, 0);
  else mostrar(slot);
}

/** @param {string} id */
function abrir(id) {
  const a = ACCESOS[id];
  if (!a || !accesoPermitido(a)) return;
  if (a.accion) /** @type {any} */ (window)[a.accion](a.arg);
  else if (a.origen) /** @type {HTMLElement} */ (document.querySelector(a.origen)).click();
  // Desde Inicio, "atrás" cierra la ventana abierta en vez de salir de la app.
  if (vistaActual === 'inicio' && !history.state) history.pushState({ mVista: 'inicio' }, '');
}

/**
 * La llama applyRolePermissions en lugar de elegir una pestaña. La primera vez
 * que entra un usuario abre Inicio; si los permisos se vuelven a aplicar con la
 * app en uso, no lo mueve de donde está.
 * @param {string} tab Pestaña inicial de computadora.
 * @returns {boolean} false en computadora: sigue el comportamiento de siempre.
 */
export function mvSesionIniciada(tab) {
  if (!esMovil()) return false;
  const quien = textoDe('#user-email') || 'sesion';
  if (usuario !== quien) {
    usuario = quien;
    vistaActual = 'inicio';
    setTabOriginal?.(tab);
    history.replaceState(null, '');
  }
  pintar();
  return true;
}

/** @type {((nombre: string) => unknown) | null} */
let setTabOriginal = null;

/** @param {Event} e */
function alTocar(e) {
  const b = /** @type {HTMLElement} */ (e.target).closest('button');
  if (!b) return;
  const w = /** @type {any} */ (window);
  if (b.dataset.mAcceso) abrir(b.dataset.mAcceso);
  else if ('mVolver' in b.dataset) mvIr('inicio');
  else if (b.dataset.mCuenta === 'actualizar') w.forceUpdateApp();
  else if (b.dataset.mCuenta === 'salir') w.signOut();
}

/**
 * Botón de cierre de la ventana de más arriba, si hay alguna abierta. Unas se
 * abren con la clase "open" y otras (Planner, Mercado Libre) con display.
 * @returns {HTMLElement | null}
 */
function botonCerrarVentana() {
  const abiertas = [
    ...document.querySelectorAll(
      '.modal-overlay, .planner-modal-backdrop, #planner-col-detail-overlay, #cargar-sheet, #pedido-cliente-picker, .vb-capa'
    ),
  ].filter((v) => getComputedStyle(v).display !== 'none');
  const capa = (/** @type {Element} */ v) => Number(getComputedStyle(v).zIndex) || 0;
  const arriba = abiertas.sort((a, b) => capa(a) - capa(b)).pop();
  return (
    arriba?.querySelector('.modal-close, .vb-volver, [onclick^="close"], [onclick$=".remove()"]') ||
    null
  );
}

/** @param {PopStateEvent} e */
function alVolver(e) {
  if (!esMovil()) return;
  const cerrar = botonCerrarVentana();
  if (cerrar) {
    // Con una ventana abierta, "atrás" la cierra y conserva la sección.
    if (vistaActual !== 'inicio') history.pushState({ mVista: vistaActual }, '');
    cerrar.click();
    return;
  }
  mostrar(e.state?.mVista || 'inicio', { historial: false });
}

/** Permisos y contadores llegan después del ingreso: repinta cuando cambian. */
function observarPermisos() {
  let pendiente = false;
  const mirar = new MutationObserver(() => {
    if (pendiente || !esMovil()) return;
    pendiente = true;
    requestAnimationFrame(() => {
      pendiente = false;
      pintar();
    });
  });
  for (const sel of ['.header', '.controls-right-group', '#tab-notif']) {
    const el = document.querySelector(sel);
    if (!el) continue;
    mirar.observe(el, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['style', 'class'],
    });
  }
  mirar.observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

function iniciar() {
  const w = /** @type {any} */ (window);
  if (typeof w.setTab !== 'function') return; // sin la app cargada no hay nada que armar
  const caja = document.getElementById('m-shell');
  if (!caja) return;

  setTabOriginal = w.setTab;
  w.setTab = (/** @type {string} */ nombre) => {
    setTabOriginal?.(nombre);
    mostrar(`tab:${pestanaVisible()}`);
  };
  // Una sola ventana, con buscador y filtro por vendedor, en la lista pedida.
  w.mvVerPedidos = (/** @type {string} */ lista) => {
    w.openEstadoModal();
    w.setEstadoTab(lista);
  };
  w.mvStock = (/** @type {string} */ sku, /** @type {boolean | null} */ hay) => {
    const { texto, clase } = etiquetaStock(
      hay,
      w.getStockRealmenteDisponible?.(sku),
      w.getStockTransito?.(sku)
    );
    return `<div class="m-solo m-stock ${clase}">${texto}</div>`;
  };
  // Botón "Stock" de Consultar stock: un solo dato. En computadora devuelve
  // false y sigue el detalle completo.
  w.mvStockLibre = (/** @type {number} */ libre) => {
    if (!esMovil()) return false;
    const capa = document.createElement('div');
    capa.className = 'modal-overlay open m-solo m-libre';
    capa.innerHTML = `<div role="dialog" aria-modal="true" aria-label="Libre para la venta"><button type="button" class="modal-close" aria-label="Cerrar">&times;</button><p>Libre para la venta:</p><strong>${Number(libre).toLocaleString('es-AR')}</strong></div>`;
    const cerrar = /** @type {HTMLElement} */ (capa.querySelector('.modal-close'));
    capa.addEventListener('click', (e) => {
      if (e.target === capa || e.target === cerrar) capa.remove();
    });
    document.body.append(capa);
    cerrar.focus();
    return true;
  };
  prepararPlanner(window.matchMedia(MOVIL));
  w.mvRendirGasto = () => {
    w.setTab('rendiciones');
    w.setRendSubtab('gasto');
  };

  caja.addEventListener('click', alTocar);
  window.addEventListener('popstate', alVolver);
  window.matchMedia(MOVIL).addEventListener('change', pintar);
  observarPermisos();
  pintar();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  Object.assign(window, { mvIr, mvSesionIniciada });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
}
