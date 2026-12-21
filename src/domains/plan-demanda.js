// @ts-nocheck
/**
 * Plan de demanda (chunk lazy): cada vendedor carga cuántas unidades piensa
 * vender por artículo y por mes. Se guarda solo, celda por celda.
 *
 * Todo pasa por `planDemandaCF`: el servidor decide de quién es el plan y si
 * se puede editar. La app nunca manda rol ni vendedor para escribir.
 */
import {
  buscarArticulos,
  mensajeError,
  nombreMes,
  textoEstado,
  validarCantidad,
} from '../pure/plan-demanda-vista.js';

const ESPERA_MS = 900;
const state = {
  datos: null, // respuesta de 'mio'
  vendorKey: '', // el que eligió gerencia
  q: '',
  error: '',
  seq: 0,
  timers: {},
  enVuelo: {}, // clave -> true mientras su guardado está en camino
  siguiente: {}, // clave -> último valor que espera su turno
  fallidas: {}, // clave -> { itemCode, mes, cantidad }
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

function htmlTarjeta(a, meses, editable) {
  const libre = a.stockLibre == null ? 'sin dato' : esc(a.stockLibre);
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
        `<td><input class="pd-celda" inputmode="numeric" autocomplete="off" aria-label="${esc(nombreMes(m))}" data-item="${esc(a.itemCode)}" data-mes="${esc(m)}" value="${a.meses?.[m] ? esc(a.meses[m]) : ''}"${editable ? '' : ' disabled'}></td>`
    )
    .join('');
  return `<article class="pd-tarjeta" data-item="${esc(a.itemCode)}">
    <header class="pd-tarjeta-cab"><div><b>${esc(a.desc)}</b><small>${esc(a.itemCode)} · Libre hoy: ${libre}</small></div>
    ${editable ? `<button type="button" class="pd-quitar" data-pd="quitar" data-item="${esc(a.itemCode)}">Quitar de mi plan</button>` : ''}</header>
    <div class="pd-meses"><table><thead><tr><th></th>${cabeza}</tr></thead><tbody>
      <tr class="pd-antes"><th scope="row">Año ant.</th>${antes}</tr>
      <tr><th scope="row">${editable ? 'Tu plan' : 'Plan'}</th>${celdas}</tr>
    </tbody></table></div>
    <p class="pd-error-celda" hidden></p>
  </article>`;
}

function htmlLista() {
  const d = state.datos;
  if (!d.articulos.length)
    return `<p class="pd-vacio">${d.puedeEditar ? 'Todavía no agregaste artículos. Buscalos arriba por código o nombre.' : 'Este vendedor todavía no cargó artículos.'}</p>`;
  return d.articulos.map((a) => htmlTarjeta(a, d.meses, d.puedeEditar)).join('');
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
  if (d.vendedores && !d.vendedores.length) {
    cuerpo.innerHTML =
      '<div class="pd-msg" role="status">Todavía no hay vendedores habilitados para cargar su plan.</div>';
    return;
  }
  // Compras ve a todos los que pueden cargar, con cuántos artículos cargó cada uno.
  const selector = d.vendedores
    ? `<label class="pd-vendedor">Vendedor <select id="pd-vendedor">${d.vendedores
        .map(
          (v) =>
            `<option value="${esc(v)}"${v === d.vendorKey ? ' selected' : ''}>${esc(v.replace(/_/g, ' '))} (${esc(d.cargados?.[v] ?? 0)})</option>`
        )
        .join('')}</select></label><span class="pd-lectura">Solo lectura</span>`
    : '';
  const buscador = d.puedeEditar
    ? `<input id="pd-q" type="search" autocomplete="off" placeholder="Buscar artículo por código o nombre…" value="${esc(state.q)}"><div id="pd-resultados"></div>`
    : '';
  cuerpo.innerHTML = `<div class="pd-barra">${selector}${buscador}<button type="button" id="pd-estado" data-pd="estado" data-estado="quieto"></button></div>
    <p id="pd-aviso" class="pd-aviso" role="alert" hidden></p>
    <p class="pd-ayuda">${d.puedeEditar ? 'Unidades que querés tener disponibles para vender cada mes. Compras lo usa para sus pedidos. Se guarda solo. "Año ant." es lo que vendiste el mismo mes del año pasado.' : 'Unidades que este vendedor quiere tener disponibles para vender cada mes. "Año ant." es lo que vendió el mismo mes del año pasado.'}</p>
    <div id="pd-lista">${htmlLista()}</div>`;
  if (state.error) avisar(state.error);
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

function marcarCelda(input, mal, mensaje) {
  input.classList.toggle('pd-mal', mal);
  const p = input.closest('.pd-tarjeta')?.querySelector('.pd-error-celda');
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

/**
 * Los guardados de una casilla salen de a uno, en orden: si llega otro valor
 * mientras uno está en camino, se manda el último cuando vuelve la respuesta.
 */
async function guardar(itemCode, mes, cantidad) {
  const clave = claveCelda(itemCode, mes);
  if (state.enVuelo[clave]) {
    state.siguiente[clave] = cantidad;
    return estadoGeneral();
  }
  state.enVuelo[clave] = true;
  estadoGeneral();
  let ms;
  try {
    const r = await llamar({ accion: 'guardarCelda', itemCode, mes, cantidad });
    ms = r?.actualizadoAt || Date.now();
    delete state.fallidas[clave];
    const art = state.datos?.articulos.find((a) => a.itemCode === itemCode);
    if (art) {
      art.meses = { ...art.meses };
      if (cantidad) art.meses[mes] = cantidad;
      else delete art.meses[mes];
    }
    const input = inputDe(itemCode, mes);
    if (input && !input.classList.contains('pd-mal-valor')) marcarCelda(input, false, '');
    if (!Object.keys(state.fallidas).length) avisar('');
  } catch (e) {
    if (!(clave in state.siguiente)) {
      state.fallidas[clave] = { itemCode, mes, cantidad };
      const input = inputDe(itemCode, mes);
      if (input) marcarCelda(input, true, '');
      avisar(mensajeError(e));
    }
  } finally {
    delete state.enVuelo[clave];
  }
  if (clave in state.siguiente) {
    const c = state.siguiente[clave];
    delete state.siguiente[clave];
    return guardar(itemCode, mes, c);
  }
  estadoGeneral(ms);
}

function alEscribir(ev) {
  const t = ev.target;
  if (t.id === 'pd-q') {
    state.q = t.value;
    pintarResultados();
    return;
  }
  if (!t.classList?.contains('pd-celda') || t.disabled) return;
  const { item, mes } = t.dataset;
  const clave = claveCelda(item, mes);
  clearTimeout(state.timers[clave]);
  const v = validarCantidad(t.value);
  if (!v.ok) {
    t.classList.add('pd-mal-valor');
    marcarCelda(t, true, v.mensaje);
    return estadoGeneral();
  }
  t.classList.remove('pd-mal-valor');
  marcarCelda(t, false, '');
  state.timers[clave] = setTimeout(() => {
    delete state.timers[clave];
    guardar(item, mes, v.valor);
  }, ESPERA_MS);
  estadoGeneral();
}

async function alTocar(ev) {
  const b = ev.target.closest?.('[data-pd]');
  if (!b) return;
  const que = b.dataset.pd;
  if (que === 'reintentar') return cargar();
  if (que === 'estado') {
    for (const f of Object.values(state.fallidas)) guardar(f.itemCode, f.mes, f.cantidad);
    return;
  }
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
  Object.assign(state, { datos: null, vendorKey: '', q: '', error: '', fallidas: {} });
  modal.classList.add('open');
  return cargar();
};

window.closePlanDemanda = () => {
  $('plan-demanda-modal')?.classList.remove('open');
  state.seq++;
};
