// @ts-nocheck
/**
 * Pedidos recomendados (chunk lazy): un pedido sugerido por cliente, con stock
 * libre. Lista de la cartera y detalle de cada pedido.
 *
 * Los datos vienen solo de `pedidosRecomendadosCF`, que decide el alcance y
 * revisa stock y precio al abrir y al enviar. Enviar deja el pedido en la lista
 * de espera; no reserva stock.
 */
import { fmtArs } from '../pure/pedidos-del-mes-view.js';
import {
  filtrarPedidos,
  textoArmado,
  textoObjetivo,
  textoResumen,
} from '../pure/recomendados-vista.js';

const state = {
  uid: null,
  q: '',
  vendedor: '',
  lista: null,
  cliente: '', // abierto en el detalle
  detalle: null,
  objetivo: '',
  resumen: null,
  enviando: false,
  aviso: '', // lo que pasó al enviar
  error: '',
  seq: 0,
};

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const articulos = (n) => (n === 1 ? '1 artículo' : `${n} artículos`);
const llamar = async (nombre, datos) =>
  (await firebase.app().functions('southamerica-east1').httpsCallable(nombre)(datos)).data;

function mensajeError(e) {
  const code = String(e?.code || '');
  if (code.includes('permission-denied')) return 'Todavía no tenés habilitada esta sección.';
  if (code.includes('not-found')) return 'Este cliente ya no tiene un pedido recomendado.';
  if (code.includes('resource-exhausted'))
    return 'Hiciste muchas consultas seguidas. Esperá unos minutos y volvé a probar.';
  return 'No pudimos traer los datos. Fijate si tenés señal y tocá Reintentar.';
}

const htmlEspera = (texto) =>
  `<div class="rec-msg" role="status"><span class="rec-giro"></span>${texto}</div>`;
const htmlError = () =>
  `<div class="rec-msg" role="alert"><p>${esc(state.error)}</p><button type="button" class="rec-btn" data-rec="reintentar">Reintentar</button></div>`;

const visiblesAhora = () => filtrarPedidos(state.lista.pedidos, state.q, state.vendedor);
const cuantosClientes = (n) => (n === 1 ? '1 cliente' : `${n} clientes`);

function htmlFilas() {
  const visibles = visiblesAhora();
  if (!visibles.length) {
    return '<div class="rec-msg">Ningún cliente coincide con la búsqueda.</div>';
  }
  const conVendedor = new Set(state.lista.pedidos.map((p) => p.vendedor)).size > 1;
  return visibles
    .map((p) => {
      const lugar = [p.localidad, conVendedor && p.vendedor].filter(Boolean).join(' · ');
      return `<button type="button" class="rec-fila" data-rec="abrir" data-cc="${esc(p.cardCode)}">
        <span class="rec-quien"><b>${esc(p.nombre)}</b>${p.clienteNuevo ? '<em>Cliente nuevo</em>' : ''}${p.orden ? `<em class="rec-enviado">Enviado · Orden ${esc(p.orden)}</em>` : ''}<small>${esc(lugar)}</small></span>
        <span class="rec-monto"><b>${esc(fmtArs(p.total))}</b><small>${articulos(p.articulos)}</small></span>
        <span class="rec-ir" aria-hidden="true">›</span></button>`;
    })
    .join('');
}

/** Solo admin y gerente: cuánto de lo recomendado se facturó. */
function htmlResumen() {
  if (!state.resumen) return '';
  const t = textoResumen(state.resumen);
  return `<dl class="rec-medicion"><div><dt>Enviados a espera este mes</dt><dd>${esc(t.enviados)}</dd></div><div><dt>Facturado este mes de recomendados</dt><dd>${esc(t.facturado)}</dd></div></dl>`;
}

function htmlLista() {
  if (state.error) return htmlError();
  if (!state.lista) return htmlEspera('Buscando los pedidos de tus clientes…');
  const { pedidos, calculadoAt } = state.lista;
  if (!pedidos.length) {
    return '<div class="rec-msg"><p>Todavía no hay pedidos recomendados.</p><p>Se arman todos los días a las 5 de la mañana con el stock libre.</p></div>';
  }
  const vendedores = [...new Set(pedidos.map((p) => p.vendedor))].sort();
  const filtro =
    vendedores.length > 1
      ? `<select id="rec-vendedor" aria-label="Vendedor"><option value="">Todos los vendedores</option>${vendedores
          .map((v) => `<option${v === state.vendedor ? ' selected' : ''}>${esc(v)}</option>`)
          .join('')}</select>`
      : '';
  return `<p class="rec-resumen"><b id="rec-cuantos">${cuantosClientes(visiblesAhora().length)}</b> con pedido armado ${esc(textoArmado(calculadoAt, Date.now()))}<span id="rec-objetivo">${esc(state.objetivo)}</span></p>
    <div id="rec-medicion">${htmlResumen()}</div>
    <div class="rec-filtros"><input id="rec-q" type="search" placeholder="Buscar cliente o localidad" aria-label="Buscar cliente o localidad" value="${esc(state.q)}">${filtro}</div>
    <div id="rec-filas" class="rec-filas">${htmlFilas()}</div>`;
}

const htmlAviso = () =>
  state.aviso ? `<p class="rec-aviso" role="alert">${esc(state.aviso)}</p>` : '';

function htmlDetalle() {
  if (state.error) return htmlError();
  const p = state.detalle;
  if (!p) return htmlEspera('Revisando el stock de este momento…');
  const razon = p.razonSocial && p.razonSocial !== p.nombre ? `${p.razonSocial} · ` : '';
  const cabeza = `<div class="rec-cliente"><h3>${esc(p.nombre)}</h3><small>${esc(razon + p.localidad)}</small></div>`;
  if (!p.lineas.length) {
    return `${cabeza}${htmlAviso()}<div class="rec-msg"><p>Los artículos de este pedido ya no tienen stock o el cliente ya los pidió.</p><p>Mañana a la mañana se arma uno nuevo.</p></div>`;
  }
  const aviso = p.bajoElMinimo
    ? `<p class="rec-aviso">Quedó menos stock que a la mañana: el pedido bajó a ${esc(fmtArs(p.total))}.</p>`
    : '';
  const filas = p.lineas
    .map(
      (l) => `<li><div class="rec-art"><b>${esc(l.desc)}</b><small>${esc(l.motivo)}</small></div>
        <div class="rec-cant"><b>${l.cantidad}</b><small>${esc(fmtArs(l.precio))} c/u</small></div>
        <div class="rec-importe">${esc(fmtArs(l.importe))}</div></li>`
    )
    .join('');
  const arriba = p.orden
    ? `<p class="rec-aviso rec-listo" role="status">${p.sumado ? `Listo. Lo sumamos a la orden ${esc(p.orden)}, que el cliente ya tenía en la lista de espera.` : `Listo. Quedó en la lista de espera como orden ${esc(p.orden)}.`}</p>`
    : `<p class="rec-texto">${p.texto.map(esc).join('<br>')}</p>${htmlAviso() || aviso}`;
  const boton = state.enviando
    ? '<button type="button" class="rec-btn rec-btn-ppal" disabled>Enviando…</button>'
    : '<button type="button" class="rec-btn rec-btn-ppal" data-rec="enviar">Enviar pedido a la lista de espera</button>';
  return `${cabeza}${arriba}
    <ul class="rec-lineas">${filas}</ul>
    <div class="rec-pie"><div class="rec-total"><span>Total sin IVA · ${articulos(p.lineas.length)}</span><b>${esc(fmtArs(p.total))}</b></div>
      <p>Estos artículos no quedan reservados.${p.orden || p.stockEnVivo ? '' : ' El stock es el de la última actualización.'}</p>
      ${p.orden ? '' : boton}</div>`;
}

/** @param {boolean} [quieto] no vuelve arriba */
function pintar(quieto) {
  const cuerpo = $('rec-cuerpo');
  if (!cuerpo) return;
  // Se agrega y se saca, no se oculta: en el celular "atrás" toca el primero que encuentra.
  const volver = $('rec-volver');
  if (state.cliente && !volver) {
    $('rec-titulo').insertAdjacentHTML(
      'beforebegin',
      '<button type="button" id="rec-volver" class="vb-volver" data-rec="volver" aria-label="Volver a la lista">‹</button>'
    );
  } else if (!state.cliente) {
    volver?.remove();
  }
  cuerpo.innerHTML = state.cliente ? htmlDetalle() : htmlLista();
  if (!quieto) cuerpo.scrollTop = 0;
}

/** Corre una consulta y descarta la respuesta si mientras tanto se pidió otra cosa. */
async function pedir(datos, alLlegar) {
  const seq = ++state.seq;
  state.error = '';
  pintar();
  try {
    const r = await llamar('pedidosRecomendadosCF', datos);
    if (seq !== state.seq) return;
    alLlegar(r);
  } catch (e) {
    if (seq !== state.seq) return;
    console.error('[recomendados] falló la consulta', e?.code || e);
    state.error = mensajeError(e);
  }
  pintar();
}

/** Solo para vendedores: mismo criterio que el Dashboard de Ventas. */
async function traerObjetivo() {
  if (window.userRole !== 'vendedor' || !window.getMonthlyTargetArs) return;
  const uid = state.uid;
  const [anio, mes] = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
  })
    .format(new Date())
    .split('-')
    .map(Number);
  const objetivo = window.getMonthlyTargetArs(window.assignedVendor, anio, mes - 1);
  if (!objetivo) return;
  try {
    const r = await llamar('pedidosDelMesCF', { anio, mes });
    if (uid !== state.uid) return;
    state.objetivo = textoObjetivo(objetivo, r.kpis.ars);
    const lugar = $('rec-objetivo');
    if (lugar) lugar.textContent = state.objetivo;
  } catch (e) {
    console.warn('[recomendados] sin objetivo', e?.code || e);
  }
}

async function traerResumen() {
  if (!['admin', 'gerente'].includes(window.userRole)) return;
  const uid = state.uid;
  try {
    const r = await llamar('pedidosRecomendadosCF', { accion: 'resumen' });
    if (uid !== state.uid) return;
    state.resumen = r;
    const lugar = $('rec-medicion');
    if (lugar) lugar.innerHTML = htmlResumen();
  } catch (e) {
    console.warn('[recomendados] sin resumen', e?.code || e);
  }
}

const traerLista = () => {
  state.lista = null;
  return pedir({ accion: 'lista' }, (r) => {
    state.lista = r;
  });
};
const traerDetalle = (cardCode) => {
  state.cliente = cardCode;
  state.detalle = null;
  state.aviso = '';
  return pedir({ accion: 'detalle', cardCode }, (r) => {
    state.detalle = r;
  });
};

/** El servidor vuelve a revisar el stock; acá solo se manda el total que se vio. */
async function enviar() {
  if (state.enviando) return;
  const { cliente, detalle } = state;
  const seq = state.seq;
  state.enviando = true;
  state.aviso = '';
  pintar(true);
  let aviso = '';
  let nuevo = detalle;
  try {
    const r = await llamar('pedidosRecomendadosCF', {
      accion: 'enviar',
      cardCode: cliente,
      total: detalle.total,
    });
    if (r.ok) {
      nuevo = { ...detalle, ...r };
      const fila = state.lista?.pedidos.find((p) => p.cardCode === cliente);
      if (fila) fila.orden = r.orden;
      traerResumen();
    } else if (r.cambio) {
      nuevo = r;
      aviso = 'El stock cambió recién. Mirá cómo quedó el pedido y volvé a tocar el botón.';
    } else aviso = r.mensaje;
  } catch (e) {
    console.error('[recomendados] falló el envío', e?.code || e);
    aviso = String(e?.code || '').includes('not-found')
      ? mensajeError(e)
      : 'No pudimos confirmar el envío. Fijate si tenés señal y volvé a tocar el botón: no se duplica.';
  }
  state.enviando = false;
  // Si mientras tanto abrió otro pedido, no se pisa lo que está mirando.
  if (seq !== state.seq) {
    if (!state.cliente && state.lista) pintar(true);
    return;
  }
  state.detalle = nuevo;
  state.aviso = aviso;
  pintar();
}

function alTocar(e) {
  const b = e.target.closest('[data-rec]');
  if (!b) return;
  const accion = b.dataset.rec;
  if (accion === 'abrir') traerDetalle(b.dataset.cc);
  else if (accion === 'enviar') enviar();
  else if (accion === 'reintentar') {
    if (state.cliente) traerDetalle(state.cliente);
    else traerLista();
  } else if (accion === 'volver') {
    state.seq++;
    state.cliente = '';
    state.error = '';
    if (state.lista) pintar();
    else traerLista();
  }
}

function alFiltrar(e) {
  if (e.target.id === 'rec-q') state.q = e.target.value;
  else if (e.target.id === 'rec-vendedor') state.vendedor = e.target.value;
  else return;
  $('rec-filas').innerHTML = htmlFilas();
  $('rec-cuantos').textContent = cuantosClientes(visiblesAhora().length);
}

window.openPedidosRecomendados = () => {
  const modal = $('pedidos-recomendados-modal');
  if (!modal) return;
  if (!modal.dataset.listo) {
    modal.dataset.listo = '1';
    modal.addEventListener('click', alTocar);
    modal.addEventListener('input', alFiltrar);
  }
  const uid = window.currentUser?.uid || null;
  Object.assign(state, {
    uid,
    q: '',
    vendedor: '',
    cliente: '',
    detalle: null,
    objetivo: '',
    resumen: null,
  });
  modal.classList.add('open');
  traerObjetivo();
  traerResumen();
  return traerLista();
};

window.closePedidosRecomendados = () => {
  $('pedidos-recomendados-modal')?.classList.remove('open');
  state.seq++;
};
