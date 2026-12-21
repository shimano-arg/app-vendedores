// @ts-nocheck
/**
 * Plan de demanda (chunk lazy): cada vendedor carga cuántas unidades piensa
 * vender por artículo y por mes. Se guarda solo, celda por celda. Compras
 * (admin y gerente) ve los planes y carga el plazo de llegada de cada artículo.
 *
 * Todo pasa por `planDemandaCF`: el servidor decide de quién es el plan y si
 * se puede editar. La app nunca manda rol ni vendedor para escribir.
 */
import {
  avisoTarde,
  buscarArticulos,
  mensajeError,
  mesesTarde,
  nombreMes,
  textoEstado,
  validarCantidad,
  validarPlazo,
} from '../pure/plan-demanda-vista.js';

const ESPERA_MS = 900;
const state = {
  datos: null, // respuesta de 'mio'
  vendorKey: '', // el que eligió gerencia
  q: '',
  error: '',
  seq: 0,
  vista: 'planes', // 'planes' | 'plazos' (solo compras)
  plazos: null, // respuesta de 'plazos'
  plazoQ: '',
  escritoPlazo: {}, // itemCode -> lo escrito que todavía no se guardó
  timers: {},
  enVuelo: {}, // clave -> true mientras su guardado está en camino
  siguiente: {}, // clave -> último valor que espera su turno
  fallidas: {}, // clave -> () => reintento
};

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const llamar = async (datos) =>
  (await firebase.app().functions('southamerica-east1').httpsCallable('planDemandaCF')(datos)).data;
const anioAntes = (mes) => {
  const [a, m] = String(mes).split('-');
  return `${Number(a) - 1}-${m}`;
};
const claveCelda = (itemCode, mes) => `${itemCode}|${mes}`;
const clavePlazo = (itemCode) => `plazo|${itemCode}`;
/** Compras es quien ve los planes de todos (admin y gerente). */
const esCompras = () => !!state.datos?.vendedores;

function ponerEstado(estado, ms) {
  const el = $('pd-estado');
  if (!el) return;
  el.textContent = textoEstado(estado, ms);
  el.dataset.estado = estado;
}

function avisar(texto) {
  const el = $('pd-aviso');
  if (!el) return;
  el.textContent = texto;
  el.hidden = !texto;
}

/** Meses tarde de un artículo según su plazo y el día de hoy del servidor. */
const tardeDe = (a) => mesesTarde(state.datos?.hoy, a.plazoMeses, state.datos?.meses || []);

function htmlTarjeta(a, meses, editable) {
  const libre = a.stockLibre == null ? 'sin dato' : esc(a.stockLibre);
  const tarde = tardeDe(a);
  const cabeza = meses.map((m) => `<th scope="col">${esc(nombreMes(m))}</th>`).join('');
  const antes = meses
    .map(
      (m) =>
        `<td>${a.referencia?.[anioAntes(m)] != null ? esc(a.referencia[anioAntes(m)]) : '–'}</td>`
    )
    .join('');
  const celdas = meses
    .map(
      (m) =>
        `<td><input class="pd-celda${tarde.has(m) ? ' pd-tarde' : ''}" inputmode="numeric" autocomplete="off" aria-label="${esc(nombreMes(m))}" data-item="${esc(a.itemCode)}" data-mes="${esc(m)}" value="${a.meses?.[m] ? esc(a.meses[m]) : ''}"${editable ? '' : ' disabled'}></td>`
    )
    .join('');
  const conTarde = [...tarde].some((m) => a.meses?.[m] > 0);
  const plazo = a.plazoMeses
    ? ` · Tarda ${esc(a.plazoMeses)} ${a.plazoMeses === 1 ? 'mes' : 'meses'} en llegar`
    : '';
  return `<article class="pd-tarjeta" data-item="${esc(a.itemCode)}">
    <header class="pd-tarjeta-cab"><div><b>${esc(a.desc)}</b><small>${esc(a.itemCode)} · Libre hoy: ${libre}${plazo}</small></div>
    ${editable ? `<button type="button" class="pd-quitar" data-pd="quitar" data-item="${esc(a.itemCode)}">Quitar de mi plan</button>` : ''}</header>
    <div class="pd-meses"><table><thead><tr><th></th>${cabeza}</tr></thead><tbody>
      <tr class="pd-antes"><th scope="row">Año ant.</th>${antes}</tr>
      <tr><th scope="row">${editable ? 'Tu plan' : 'Plan'}</th>${celdas}</tr>
    </tbody></table></div>
    <p class="pd-aviso-tarde"${conTarde ? '' : ' hidden'}>${a.plazoMeses ? esc(avisoTarde(a.plazoMeses, state.datos.hoy)) : ''}</p>
    <p class="pd-error-celda" hidden></p>
  </article>`;
}

/** Muestra u oculta el aviso de "tarde" de una tarjeta según lo escrito. */
function actualizarAvisoTarde(tarjeta) {
  const p = tarjeta?.querySelector('.pd-aviso-tarde');
  if (!p) return;
  const hay = [...tarjeta.querySelectorAll('input.pd-celda.pd-tarde')].some((i) => {
    const v = validarCantidad(i.value);
    return v.ok && v.valor > 0;
  });
  p.hidden = !hay || !p.textContent;
}

function htmlLista() {
  const d = state.datos;
  if (!d.articulos.length)
    return `<p class="pd-vacio">${d.puedeEditar ? 'Todavía no agregaste artículos. Buscalos arriba por código o nombre.' : 'Este vendedor todavía no cargó artículos.'}</p>`;
  return d.articulos.map((a) => htmlTarjeta(a, d.meses, d.puedeEditar)).join('');
}

function htmlPestanas() {
  if (!esCompras()) return '';
  const boton = (id, vista, texto) =>
    `<button type="button" id="${id}" class="pd-tab" data-pd="tab" data-tab="${vista}" aria-pressed="${state.vista === vista}">${texto}</button>`;
  return `<div class="pd-tabs">${boton('pd-tab-planes', 'planes', 'Planes')}${boton('pd-tab-plazos', 'plazos', 'Plazos de llegada')}</div>`;
}

function pintar() {
  const cuerpo = $('pd-cuerpo');
  if (!cuerpo) return;
  const d = state.datos;
  if (state.error && !d) {
    cuerpo.innerHTML = `<div class="pd-msg" role="alert"><p>${esc(state.error)}</p><button type="button" class="pd-btn" data-pd="reintentar">Reintentar</button></div>`;
    return;
  }
  if (!d) {
    cuerpo.innerHTML = '<div class="pd-msg" role="status">Cargando tu plan…</div>';
    return;
  }
  const estado =
    '<button type="button" id="pd-estado" data-pd="estado" data-estado="quieto"></button>';
  if (state.vista === 'plazos') {
    cuerpo.innerHTML = `${htmlPestanas()}<div class="pd-barra"><span class="pd-ayuda-linea">Meses que tarda en llegar cada artículo desde que se pide.</span>${estado}</div>
      <p id="pd-aviso" class="pd-aviso" role="alert" hidden></p>
      <div id="pd-plazos-cont">${htmlPlazos()}</div>`;
    return;
  }
  const selector = d.vendedores
    ? `<label class="pd-vendedor">Vendedor <select id="pd-vendedor">${d.vendedores
        .map(
          (v) =>
            `<option value="${esc(v)}"${v === d.vendorKey ? ' selected' : ''}>${esc(v.replace(/_/g, ' '))}</option>`
        )
        .join('')}</select></label><span class="pd-lectura">Solo lectura</span>`
    : '';
  const buscador = d.puedeEditar
    ? `<input id="pd-q" type="search" autocomplete="off" placeholder="Buscar artículo por código o nombre…" value="${esc(state.q)}"><div id="pd-resultados"></div>`
    : '';
  cuerpo.innerHTML = `${htmlPestanas()}<div class="pd-barra">${selector}${buscador}${estado}</div>
    <p id="pd-aviso" class="pd-aviso" role="alert" hidden></p>
    <p class="pd-ayuda">${d.puedeEditar ? 'Unidades que pensás vender cada mes. Se guarda solo. "Año ant." es lo que vendiste el mismo mes del año pasado. En amarillo, los meses a los que el artículo ya no llega.' : 'Unidades que este vendedor piensa vender cada mes. "Año ant." es lo que vendió el mismo mes del año pasado.'}</p>
    <div id="pd-lista">${htmlLista()}</div>`;
  if (state.error) avisar(state.error);
}

function htmlPlazos() {
  const p = state.plazos;
  if (!p) return '<div class="pd-msg" role="status">Cargando plazos…</div>';
  if (p.error)
    return `<div class="pd-msg" role="alert"><p>${esc(p.error)}</p><button type="button" class="pd-btn" data-pd="reintentar-plazos">Reintentar</button></div>`;
  const opciones = p.familias
    .map((f) => `<option value="${esc(f.fam)}">${esc(f.fam)} (${esc(f.n)})</option>`)
    .join('');
  return `<div class="pd-fam-caja"><b>Plazo para toda una familia</b>
      <div class="pd-fam-fila"><select id="pd-fam" aria-label="Familia"><option value="">Elegí una familia…</option>${opciones}</select>
      <input id="pd-fam-plazo" inputmode="numeric" autocomplete="off" placeholder="Meses" aria-label="Meses para la familia">
      <button type="button" id="pd-fam-aplicar" class="pd-btn" data-pd="familia">Aplicar</button></div>
      <p id="pd-fam-msg" class="pd-fam-msg" hidden></p></div>
    <input id="pd-plazo-q" type="search" autocomplete="off" placeholder="Buscar artículo por código o nombre…" value="${esc(state.plazoQ)}">
    <div id="pd-plazos">${htmlFilasPlazos()}</div>`;
}

function htmlFilasPlazos() {
  const p = state.plazos;
  const q = state.plazoQ.trim();
  const productos = typeof PRODUCTS !== 'undefined' && Array.isArray(PRODUCTS) ? PRODUCTS : [];
  const enLista = new Set(p.articulos.map((a) => a.itemCode));
  const deLista =
    q.length >= 2
      ? new Set(
          buscarArticulos(
            p.articulos.map((a) => ({ code: a.itemCode, desc: a.desc })),
            q,
            new Set(),
            500
          ).map((x) => x.code)
        )
      : null;
  const filas = p.articulos.filter((a) => !deLista || deLista.has(a.itemCode));
  // Lo que se busca y no está en la lista sale del catálogo, sin plazo.
  if (q.length >= 2)
    for (const x of buscarArticulos(productos, q, enLista))
      filas.push({
        itemCode: x.code.trim().toUpperCase(),
        desc: x.desc,
        plazoMeses: null,
        plazoSugerido: null,
        enPlanes: 0,
      });
  if (!filas.length)
    return `<p class="pd-vacio">${q ? 'No hay artículos con esa búsqueda.' : 'Todavía ningún vendedor cargó artículos. Buscá uno para ponerle plazo.'}</p>`;
  return filas
    .map(
      (a) => `<div class="pd-plazo-fila" data-item="${esc(a.itemCode)}"><div><b>${esc(a.desc)}</b>
      <small>${esc(a.itemCode)} · Sugerido: ${a.plazoSugerido == null ? '–' : esc(a.plazoSugerido)} · ${a.enPlanes === 1 ? 'En 1 plan' : `En ${esc(a.enPlanes)} planes`}</small></div>
      <label class="pd-plazo-campo">Meses <input class="pd-plazo${a.itemCode in state.escritoPlazo && !validarPlazo(state.escritoPlazo[a.itemCode]).ok ? ' pd-mal pd-mal-valor' : ''}" inputmode="numeric" autocomplete="off" data-item="${esc(a.itemCode)}" value="${esc(a.itemCode in state.escritoPlazo ? state.escritoPlazo[a.itemCode] : (a.plazoMeses ?? ''))}"></label>
      <p class="pd-error-celda" hidden></p></div>`
    )
    .join('');
}

async function cargarPlazos() {
  const seq = state.seq;
  try {
    const r = await llamar({ accion: 'plazos' });
    if (seq !== state.seq) return;
    state.plazos = r;
  } catch (e) {
    if (seq !== state.seq) return;
    state.plazos = { error: mensajeError(e) };
  }
  if (state.vista === 'plazos') {
    const c = $('pd-plazos-cont');
    if (c) c.innerHTML = htmlPlazos();
  }
}

function pintarResultados() {
  const caja = $('pd-resultados');
  if (!caja) return;
  const productos = typeof PRODUCTS !== 'undefined' && Array.isArray(PRODUCTS) ? PRODUCTS : [];
  const enPlan = new Set(state.datos.articulos.map((a) => a.itemCode));
  const r = buscarArticulos(productos, state.q, enPlan);
  caja.innerHTML = r
    .map((p) =>
      p.enPlan
        ? `<div class="pd-resultado pd-ya"><span>${esc(p.desc)} <small>${esc(p.code)}</small></span><em>Ya está</em></div>`
        : `<button type="button" class="pd-resultado" data-pd="agregar" data-code="${esc(p.code)}"><span>${esc(p.desc)} <small>${esc(p.code)}</small></span><em>Agregar</em></button>`
    )
    .join('');
}

async function cargar() {
  const seq = ++state.seq;
  state.error = '';
  pintar();
  try {
    const datos = await llamar({
      accion: 'mio',
      ...(state.vendorKey ? { vendorKey: state.vendorKey } : {}),
    });
    if (seq !== state.seq) return;
    state.datos = datos;
  } catch (e) {
    if (seq !== state.seq) return;
    state.error = mensajeError(e);
  }
  pintar();
}

/** Rojo y mensaje debajo, en la tarjeta o en la fila de plazo. */
function marcarCelda(input, mal, mensaje) {
  input.classList.toggle('pd-mal', mal);
  const p = input.closest('.pd-tarjeta, .pd-plazo-fila')?.querySelector('.pd-error-celda');
  if (p) {
    p.textContent = mensaje || '';
    p.hidden = !mensaje;
  }
}

/** Estado general: guardando mientras haya algo pendiente o en camino. */
function estadoGeneral(ms) {
  if (Object.keys(state.timers).length || Object.keys(state.enVuelo).length)
    return ponerEstado('guardando');
  if (Object.keys(state.fallidas).length) return ponerEstado('error');
  ponerEstado('guardado', ms);
}

const inputDe = (itemCode, mes) =>
  document.querySelector(
    `input.pd-celda[data-item="${CSS.escape(itemCode)}"][data-mes="${CSS.escape(mes)}"]`
  );
const inputPlazo = (itemCode) =>
  document.querySelector(`input.pd-plazo[data-item="${CSS.escape(itemCode)}"]`);

/**
 * Los guardados de una misma clave salen de a uno, en orden: si llega otro
 * valor mientras uno está en camino, se manda el último al volver la respuesta.
 * `tarea` = { enviar(valor), listo(valor, r), input() }.
 */
async function guardarEnOrden(clave, valor, tarea) {
  if (state.enVuelo[clave]) {
    state.siguiente[clave] = valor;
    return estadoGeneral();
  }
  state.enVuelo[clave] = true;
  estadoGeneral();
  let ms;
  try {
    const r = await tarea.enviar(valor);
    ms = r?.actualizadoAt || Date.now();
    delete state.fallidas[clave];
    tarea.listo(valor);
    const input = tarea.input();
    if (input && !input.classList.contains('pd-mal-valor')) marcarCelda(input, false, '');
    if (!Object.keys(state.fallidas).length) avisar('');
  } catch (e) {
    if (!(clave in state.siguiente)) {
      state.fallidas[clave] = () => guardarEnOrden(clave, valor, tarea);
      const input = tarea.input();
      if (input) marcarCelda(input, true, '');
      avisar(mensajeError(e));
    }
  } finally {
    delete state.enVuelo[clave];
  }
  if (clave in state.siguiente) {
    const v = state.siguiente[clave];
    delete state.siguiente[clave];
    return guardarEnOrden(clave, v, tarea);
  }
  tarea.alTerminar?.();
  estadoGeneral(ms);
}

function guardar(itemCode, mes, cantidad) {
  return guardarEnOrden(claveCelda(itemCode, mes), cantidad, {
    enviar: (c) => llamar({ accion: 'guardarCelda', itemCode, mes, cantidad: c }),
    listo: (c) => {
      const art = state.datos?.articulos.find((a) => a.itemCode === itemCode);
      if (!art) return;
      art.meses = { ...art.meses };
      if (c) art.meses[mes] = c;
      else delete art.meses[mes];
    },
    input: () => inputDe(itemCode, mes),
  });
}

function guardarPlazo(itemCode, plazoMeses) {
  return guardarEnOrden(clavePlazo(itemCode), plazoMeses, {
    enviar: (v) => llamar({ accion: 'guardarPlazo', itemCode, plazoMeses: v }),
    listo: (v) => {
      const fila = state.plazos?.articulos?.find((a) => a.itemCode === itemCode);
      if (fila) fila.plazoMeses = v;
      else
        state.plazos?.articulos?.push({
          itemCode,
          desc:
            inputPlazo(itemCode)?.closest('.pd-plazo-fila')?.querySelector('b')?.textContent ||
            itemCode,
          plazoMeses: v,
          plazoSugerido: null,
          enPlanes: 0,
        });
      const art = state.datos?.articulos.find((a) => a.itemCode === itemCode);
      if (art) art.plazoMeses = v;
    },
    input: () => inputPlazo(itemCode),
    alTerminar: () => {
      const clave = clavePlazo(itemCode);
      if (clave in state.timers || clave in state.siguiente || clave in state.fallidas) return;
      const v = validarPlazo(state.escritoPlazo[itemCode] ?? '');
      if (v.ok) delete state.escritoPlazo[itemCode];
    },
  });
}

/** Debounce común: valida, marca y programa el guardado. */
function programar(t, clave, validacion, guardarValor) {
  clearTimeout(state.timers[clave]);
  delete state.timers[clave];
  if (!validacion.ok) {
    t.classList.add('pd-mal-valor');
    marcarCelda(t, true, validacion.mensaje);
    return estadoGeneral();
  }
  t.classList.remove('pd-mal-valor');
  marcarCelda(t, false, '');
  state.timers[clave] = setTimeout(() => {
    delete state.timers[clave];
    guardarValor(validacion.valor);
  }, ESPERA_MS);
  estadoGeneral();
}

function reiniciarFamilia() {
  const b = $('pd-fam-aplicar');
  if (b) {
    delete b.dataset.confirmar;
    b.textContent = 'Aplicar';
  }
}

function avisoFamilia(texto) {
  const p = $('pd-fam-msg');
  if (!p) return;
  p.textContent = texto;
  p.hidden = !texto;
}

function alEscribir(ev) {
  const t = ev.target;
  if (t.id === 'pd-q') {
    state.q = t.value;
    pintarResultados();
    return;
  }
  if (t.id === 'pd-plazo-q') {
    state.plazoQ = t.value;
    const c = $('pd-plazos');
    if (c) c.innerHTML = htmlFilasPlazos();
    return;
  }
  if (t.id === 'pd-fam-plazo') {
    reiniciarFamilia();
    avisoFamilia('');
    return;
  }
  if (t.classList?.contains('pd-plazo')) {
    const { item } = t.dataset;
    state.escritoPlazo[item] = t.value;
    programar(t, clavePlazo(item), validarPlazo(t.value), (v) => guardarPlazo(item, v));
    return;
  }
  if (!t.classList?.contains('pd-celda') || t.disabled) return;
  const { item, mes } = t.dataset;
  programar(t, claveCelda(item, mes), validarCantidad(t.value), (v) => guardar(item, mes, v));
  actualizarAvisoTarde(t.closest('.pd-tarjeta'));
}

async function aplicarFamilia(b) {
  const fam = $('pd-fam')?.value || '';
  const v = validarPlazo($('pd-fam-plazo')?.value || '');
  if (!fam) return avisoFamilia('Elegí una familia.');
  if (!v.ok || v.valor == null) return avisoFamilia('Poné meses enteros, de 1 a 24');
  if (!b.dataset.confirmar) {
    const n = state.plazos.familias.find((f) => f.fam === fam)?.n || 0;
    b.dataset.confirmar = '1';
    b.textContent = `Aplicar a ${n} ${n === 1 ? 'artículo' : 'artículos'}`;
    return avisoFamilia(
      `Se pisa el plazo de todos los artículos de ${fam}. Tocá de nuevo para confirmar.`
    );
  }
  b.disabled = true;
  try {
    const r = await llamar({ accion: 'plazoFamilia', fam, plazoMeses: v.valor });
    reiniciarFamilia();
    state.plazos = null;
    await cargarPlazos();
    avisoFamilia(
      `Listo: ${r.cambiados} ${r.cambiados === 1 ? 'artículo cambiado' : 'artículos cambiados'}.`
    );
  } catch (e) {
    // Puede haber quedado aplicado a una parte: se recarga la lista y el botón
    // vuelve a pedir confirmación.
    reiniciarFamilia();
    state.plazos = null;
    await cargarPlazos();
    avisoFamilia(`${mensajeError(e)} Puede haber quedado aplicado a una parte: revisá la lista.`);
  } finally {
    const nuevo = $('pd-fam-aplicar');
    if (nuevo) nuevo.disabled = false;
  }
}

async function alTocar(ev) {
  const b = ev.target.closest?.('[data-pd]');
  if (!b) return;
  const que = b.dataset.pd;
  if (que === 'reintentar') return cargar();
  if (que === 'reintentar-plazos') {
    state.plazos = null;
    pintar();
    return cargarPlazos();
  }
  if (que === 'estado') {
    for (const reintentar of Object.values(state.fallidas)) reintentar();
    return;
  }
  if (que === 'tab') {
    if (state.vista === b.dataset.tab) return;
    state.vista = b.dataset.tab;
    pintar();
    estadoGeneral();
    if (state.vista === 'plazos' && !state.plazos) cargarPlazos();
    return;
  }
  if (que === 'familia') return aplicarFamilia(b);
  if (que === 'agregar' || que === 'quitar') {
    const itemCode = que === 'agregar' ? b.dataset.code : b.dataset.item;
    b.disabled = true;
    try {
      // Solo se agrega o se saca esa tarjeta: las demás conservan lo que se
      // está escribiendo.
      const lista = $('pd-lista');
      if (que === 'agregar') {
        const a = await llamar({ accion: 'agregar', itemCode });
        const yaEstaba = state.datos.articulos.some((x) => x.itemCode === a.itemCode);
        state.datos.articulos = [
          ...state.datos.articulos.filter((x) => x.itemCode !== a.itemCode),
          a,
        ];
        state.q = '';
        const q = $('pd-q');
        if (q) q.value = '';
        pintarResultados();
        if (!yaEstaba) {
          if (state.datos.articulos.length === 1) lista.innerHTML = '';
          lista.insertAdjacentHTML(
            'beforeend',
            htmlTarjeta(a, state.datos.meses, state.datos.puedeEditar)
          );
        }
      } else {
        await llamar({ accion: 'quitar', itemCode });
        for (const k of Object.keys(state.timers))
          if (k.startsWith(`${itemCode}|`)) {
            clearTimeout(state.timers[k]);
            delete state.timers[k];
          }
        for (const k of Object.keys(state.fallidas))
          if (k.startsWith(`${itemCode}|`)) delete state.fallidas[k];
        state.datos.articulos = state.datos.articulos.filter((x) => x.itemCode !== itemCode);
        lista.querySelector(`.pd-tarjeta[data-item="${CSS.escape(itemCode)}"]`)?.remove();
        if (!state.datos.articulos.length) lista.innerHTML = htmlLista();
        estadoGeneral();
      }
      avisar('');
    } catch (e) {
      b.disabled = false;
      avisar(mensajeError(e));
    }
  }
}

function alCambiar(ev) {
  if (ev.target.id === 'pd-fam') {
    reiniciarFamilia();
    avisoFamilia('');
    return;
  }
  if (ev.target.id !== 'pd-vendedor') return;
  state.vendorKey = ev.target.value;
  state.datos = null;
  cargar();
}

window.openPlanDemanda = () => {
  const modal = $('plan-demanda-modal');
  if (!modal) return;
  if (!modal.dataset.listo) {
    modal.dataset.listo = '1';
    modal.addEventListener('click', alTocar);
    modal.addEventListener('input', alEscribir);
    modal.addEventListener('change', alCambiar);
  }
  // Lo que está en camino o esperando sigue y se guarda aunque se cierre.
  Object.assign(state, {
    datos: null,
    vendorKey: '',
    q: '',
    error: '',
    fallidas: {},
    vista: 'planes',
    plazos: null,
    plazoQ: '',
    escritoPlazo: {},
  });
  modal.classList.add('open');
  return cargar();
};

window.closePlanDemanda = () => {
  $('plan-demanda-modal')?.classList.remove('open');
  state.seq++;
};
