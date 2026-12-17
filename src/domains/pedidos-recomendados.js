// @ts-nocheck
/**
 * Pedidos recomendados (chunk lazy): un pedido sugerido por cliente, con stock
 * libre. Lista de la cartera y detalle de cada pedido.
 *
 * Los datos vienen solo de `pedidosRecomendadosCF`, que decide el alcance y
 * revisa stock y precio al abrir. Esta pantalla no reserva ni carga nada.
 */
import { fmtArs } from '../pure/pedidos-del-mes-view.js';
import {
  filtrarPedidos,
  textoArmado,
  textoCompartir,
  textoObjetivo,
} from '../pure/recomendados-vista.js';

const state = {
  uid: null,
  q: '',
  vendedor: '',
  lista: null,
  cliente: '', // abierto en el detalle
  detalle: null,
  objetivo: '',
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
        <span class="rec-quien"><b>${esc(p.nombre)}</b>${p.clienteNuevo ? '<em>Cliente nuevo</em>' : ''}<small>${esc(lugar)}</small></span>
        <span class="rec-monto"><b>${esc(fmtArs(p.total))}</b><small>${articulos(p.articulos)}</small></span>
        <span class="rec-ir" aria-hidden="true">›</span></button>`;
    })
    .join('');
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
    <div class="rec-filtros"><input id="rec-q" type="search" placeholder="Buscar cliente o localidad" aria-label="Buscar cliente o localidad" value="${esc(state.q)}">${filtro}</div>
    <div id="rec-filas" class="rec-filas">${htmlFilas()}</div>`;
}

function htmlDetalle() {
  if (state.error) return htmlError();
  const p = state.detalle;
  if (!p) return htmlEspera('Revisando el stock de este momento…');
  const razon = p.razonSocial && p.razonSocial !== p.nombre ? `${p.razonSocial} · ` : '';
  const cabeza = `<div class="rec-cliente"><h3>${esc(p.nombre)}</h3><small>${esc(razon + p.localidad)}</small></div>`;
  if (!p.lineas.length) {
    return `${cabeza}<div class="rec-msg"><p>Los artículos de este pedido ya no tienen stock o el cliente ya los pidió.</p><p>Mañana a la mañana se arma uno nuevo.</p></div>`;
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
  return `${cabeza}<p class="rec-texto">${p.texto.map(esc).join('<br>')}</p>${aviso}
    <ul class="rec-lineas">${filas}</ul>
    <div class="rec-pie"><div class="rec-total"><span>Total sin IVA · ${articulos(p.lineas.length)}</span><b>${esc(fmtArs(p.total))}</b></div>
      <p>Estos artículos no quedan reservados.${p.stockEnVivo ? '' : ' El stock es el de la última actualización.'}</p>
      <button type="button" class="rec-btn rec-btn-ppal" data-rec="compartir">Compartir con el cliente</button></div>`;
}

function pintar() {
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
  cuerpo.scrollTop = 0;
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

const traerLista = () => {
  state.lista = null;
  return pedir({ accion: 'lista' }, (r) => {
    state.lista = r;
  });
};
const traerDetalle = (cardCode) => {
  state.cliente = cardCode;
  state.detalle = null;
  return pedir({ accion: 'detalle', cardCode }, (r) => {
    state.detalle = r;
  });
};

async function compartir(boton) {
  const text = textoCompartir(state.detalle);
  try {
    if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
      await navigator.share({ text });
      return;
    }
    await navigator.clipboard.writeText(text);
    boton.textContent = 'Copiado. Pegalo en WhatsApp o en un mail';
  } catch (e) {
    if (e?.name === 'AbortError') return; // cerró el menú de compartir
    boton.textContent = 'No se pudo copiar. Probá de nuevo';
  }
}

function alTocar(e) {
  const b = e.target.closest('[data-rec]');
  if (!b) return;
  const accion = b.dataset.rec;
  if (accion === 'abrir') traerDetalle(b.dataset.cc);
  else if (accion === 'compartir') compartir(b);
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
  Object.assign(state, { uid, q: '', vendedor: '', cliente: '', detalle: null, objetivo: '' });
  modal.classList.add('open');
  traerObjetivo();
  return traerLista();
};

window.closePedidosRecomendados = () => {
  $('pedidos-recomendados-modal')?.classList.remove('open');
  state.seq++;
};
