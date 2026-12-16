// @ts-check
/**
 * Pantalla "validar backorder al cargar": quien carga un pedido decide cuántas
 * unidades le quedan en backorder al cliente de cada producto repetido.
 *
 * Primera mitad: estado puro. Segunda mitad: vista. Las reglas son las de
 * `resolver`, el mismo que usa el servidor; acá no se repiten. Importar el
 * módulo no toca window ni document: src/main.js lo publica.
 */

import { normSku, resolver } from '../pure/backorder-carga.js';
import * as T from '../pure/backorder-carga-texts.js';

/** @typedef {import('../pure/backorder-carga.js').Fila} Fila */
/**
 * @typedef {{ sku: string, e: number, q: number, xVisto: number }} Decision
 * @typedef {{ sku: string, q: number, xVisto: number }} DecisionOtro
 * @typedef {{ decisiones: Decision[], otros: DecisionOtro[] }} Salida
 * @typedef {{ clientName: string, repetidos: Fila[], otros: Fila[],
 *   puedeBajar: Record<string, boolean>, skus?: string[] }} Datos
 * @typedef {(Decision|DecisionOtro)[] | Salida} Previas
 */
/**
 * `e` y `q` son el texto del campo tal como se escribió. `manual`: `q` lo
 * escribió el usuario y la propuesta no lo pisa. `suma`: eligió sumar las
 * nuevas, y la propuesta las incluye aunque cambie la entrega. `cambio`: los números son
 * otros desde la última vez y hay que volver a decidir.
 * `entrega`: la pantalla ofrece entregar (no es "otro" ni Generar Backorder).
 * @typedef {{ fila: Fila, otro: boolean, puede: boolean, entrega: boolean, tope: number,
 *   e: string, q: string, manual: boolean, suma: boolean, cambio: boolean }} Renglon
 * @typedef {{ repetidos: Renglon[], otros: Renglon[], cambiaron: boolean }} Estado
 * @typedef {{ ok: true, e: number, q: number, r: { n: number, quitarDePedidos: number } }
 *   | { ok: false, motivo: 'NUMERO'|'MAXIMO'|'STOCK'|'SIN_PERMISO'|null, campo: 'e'|'q'|null }} Evaluacion
 */

// ---------------------------------------------------------------- Estado puro

/**
 * Vacío: null (sin decidir). Algo que no es un entero sin signo: NaN.
 * @param {string} texto
 * @returns {number|null}
 */
function leer(texto) {
  const t = texto.trim();
  if (!t) return null;
  return /^\d+$/.test(t) ? Number(t) : Number.NaN;
}

/** @param {Renglon} r @param {number} e @param {number} q @param {boolean} [puede] */
const probar = ({ fila, puede: propio }, e, q, puede = propio) =>
  resolver({ p: fila.p, w: fila.w, y: fila.y, e, q, libre: fila.libre, puedeBajar: puede });

/**
 * Lo que queda en backorder si solo se elige la entrega.
 * @param {Fila} fila @param {number} e @param {boolean} suma
 */
const proponer = ({ x, y }, e, suma) => Math.max(0, (suma ? x + y : x) - e);

/** ¿`q` es lo que deja "Sumar"? @param {Fila} fila @param {number} e @param {number} q */
const esSuma = (fila, e, q) => fila.y > 0 && q === proponer(fila, e, true);

/**
 * Valores de los botones "Desestimar nuevas" y "Sumar". Conservan la entrega ya
 * decidida en la orden en espera, hasta donde alcance.
 * @param {Renglon} r
 */
export function atajos({ fila, tope }) {
  const { x, y, eInicial } = fila;
  const e = Math.min(eInicial, tope);
  // Desestimar deja lo que ya tenía, ni una unidad más.
  const eSinNuevas = Math.min(e, x);
  return {
    desestimar: { e: eSinNuevas, q: x - eSinNuevas },
    sumar: { e, q: x + y - e },
  };
}

/**
 * Entrega ya decidida en la orden en espera que hoy no se puede cumplir entera.
 * @param {Renglon} r
 * @returns {{ prevista: number, tope: number, libre: number }|null}
 */
export function recorte({ fila, entrega, tope }) {
  if (!entrega || fila.eInicial <= tope) return null;
  return { prevista: fila.eInicial, tope, libre: fila.libre };
}

/**
 * ¿Está decidido? Sin motivo: falta completar un campo.
 * @param {Renglon} r
 * @returns {Evaluacion}
 */
export function evaluar(r) {
  const e = leer(r.e);
  const q = leer(r.q);
  if (e !== null) {
    const soloE = probar(r, e, 0, true);
    if (!soloE.ok) return { ok: false, motivo: soloE.motivo, campo: 'e' };
  }
  if (q !== null) {
    const todo = probar(r, e ?? 0, q);
    if (!todo.ok) return { ok: false, motivo: todo.motivo, campo: 'q' };
    if (e !== null) return { ok: true, e, q, r: todo };
  }
  return { ok: false, motivo: null, campo: null };
}

/**
 * @param {Datos} data
 * @param {Previas} [previas] decisiones anteriores, o el resultado completo de la
 *   pantalla para conservar también los otros productos
 * @param {{ sinEntrega?: boolean }} [opts]
 * @returns {Estado}
 */
export function estadoInicial(data, previas, { sinEntrega = false } = {}) {
  const lista = Array.isArray(previas)
    ? previas
    : [...(previas?.decisiones || []), ...(previas?.otros || [])];
  const antes = new Map(lista.map((d) => [normSku(d.sku), d]));
  const reabre = !!previas;
  let cambiaron = false;

  /** @param {Fila} fila @param {boolean} otro @returns {Renglon} */
  const renglon = (fila, otro) => {
    const entrega = !otro && !sinEntrega;
    const tope = entrega ? Math.min(fila.libre, fila.x + fila.y) : 0;
    /** @type {Renglon} */
    const nuevo = {
      fila,
      otro,
      puede: data.puedeBajar?.[fila.sku] === true,
      entrega,
      tope,
      e: String(Math.min(fila.eInicial, tope)),
      q: otro ? String(fila.x) : '',
      manual: false,
      suma: false,
      cambio: false,
    };
    const sku = normSku(fila.sku);
    const previa = antes.get(sku);
    antes.delete(sku);
    if (!reabre || (otro && !previa)) return nuevo;
    const e = previa && 'e' in previa ? previa.e : 0;
    // Sin campo de entrega no se podría corregir: se vuelve a preguntar.
    // Un "otro" que pasó a solo lectura ya no se puede enviar.
    const sinCampo = (e > 0 && tope === 0) || (otro && !nuevo.puede);
    if (previa?.xVisto !== fila.x || sinCampo) {
      cambiaron = true;
      return { ...nuevo, cambio: true };
    }
    // Si era la propuesta, tiene que seguir a la entrega cuando se corrija.
    const suma = esSuma(fila, e, previa.q);
    const manual = !suma && previa.q !== proponer(fila, e, false);
    const conservado = { ...nuevo, e: String(e), q: String(previa.q), manual, suma };
    if (!evaluar(conservado).ok) cambiaron = true;
    return conservado;
  };

  const repetidos = data.repetidos.map((f) => renglon(f, false));
  const otros = data.otros.map((f) => renglon(f, true));
  // Lo que sobra en `antes` es un producto que ya no está en backorder.
  return { repetidos, otros, cambiaron: cambiaron || antes.size > 0 };
}

/**
 * Cambia un renglón; devuelve un estado nuevo. Solo `e`: propone `q` = lo que ya
 * tenía (más lo nuevo, si eligió sumar) menos lo que se entrega. Los dos juntos (botones) no cuentan como
 * escritos a mano.
 * @param {Estado} estado
 * @param {string} sku
 * @param {{ e?: string|number, q?: string|number }} cambio
 * @returns {Estado}
 */
export function cambiar(estado, sku, { e, q }) {
  /** @param {Renglon} r @returns {Renglon} */
  const aplicar = (r) => {
    if (normSku(r.fila.sku) !== normSku(sku) || (r.otro && !r.puede)) return r;
    const n = { ...r };
    if (e !== undefined && r.tope > 0) n.e = String(e);
    if (q !== undefined) {
      n.q = String(q);
      n.manual = e === undefined && n.q.trim() !== '';
      n.suma = e !== undefined && esSuma(r.fila, Number(n.e), Number(q));
    } else if (n.e !== r.e && !r.manual) {
      const num = leer(n.e);
      const sirve = num !== null && probar(r, num, 0, true).ok;
      n.q = sirve ? String(proponer(r.fila, num, r.suma)) : '';
    }
    if (n.cambio && evaluar(n).ok) n.cambio = false;
    return n;
  };
  return { ...estado, repetidos: estado.repetidos.map(aplicar), otros: estado.otros.map(aplicar) };
}

/**
 * Descarta lo nuevo de cada repetido; una entrega ya decidida se conserva.
 * @param {Estado} estado
 * @returns {Estado}
 */
export function desestimarTodas(estado) {
  return {
    ...estado,
    repetidos: estado.repetidos.map((r) => {
      const { e, q } = atajos(r).desestimar;
      return { ...r, e: String(e), q: String(q), manual: false, suma: false, cambio: false };
    }),
  };
}

/**
 * @param {Estado} estado
 * @returns {{ faltan: number, antes: number, despues: number, puedeGuardar: boolean }}
 *   lo que falta decidir cuenta en `despues` como está hoy
 */
export function resumen(estado) {
  let faltan = 0;
  let antes = 0;
  let despues = 0;
  for (const r of [...estado.repetidos, ...estado.otros]) {
    const v = evaluar(r);
    antes += r.fila.x;
    despues += v.ok ? v.q : r.fila.x;
    // Un "otro" de solo lectura no se envía: no puede trabar el guardado.
    if (!v.ok && !(r.otro && !r.puede)) faltan++;
  }
  return { faltan, antes, despues, puedeGuardar: faltan === 0 };
}

/**
 * Lo que se envía al servidor. Vale solo si `resumen(estado).puedeGuardar`.
 * @param {Estado} estado
 * @returns {Salida}
 */
export function salida(estado) {
  return {
    decisiones: estado.repetidos.map(({ fila, e, q }) => ({
      sku: fila.sku,
      e: Number(e),
      q: Number(q),
      xVisto: fila.x,
    })),
    otros: estado.otros
      .filter((r) => r.puede && Number(r.q) !== r.fila.x)
      .map(({ fila, q }) => ({ sku: fila.sku, q: Number(q), xVisto: fila.x })),
  };
}

/**
 * Qué pasa con las unidades de un renglón decidido, para explicarlo.
 * @param {Renglon} renglon
 * @returns {T.Detalle|null}
 */
export function detalle(renglon) {
  const v = evaluar(renglon);
  if (!v.ok) return null;
  const { x, y, w, origenes, eInicial } = renglon.fila;
  let resto = v.r.quitarDePedidos;
  const dePedidos = [];
  for (const o of origenes) {
    const unidades = Math.min(resto, o.qty);
    if (unidades > 0) dePedidos.push({ fecha: o.fecha, unidades });
    resto -= unidades;
  }
  return {
    x,
    e: v.e,
    q: v.q,
    // Con una entrega nueva y menos backorder, "desestimar" confundiría: algo se lleva.
    desestimadas: v.e <= eInicial || v.q >= x ? Math.min(y, x + y - v.e - v.q) : 0,
    entregaAnulada: renglon.tope > 0 && v.e === 0 ? eInicial : 0,
    alGuardar: Math.min(x, v.e + v.q),
    deEspera: Math.max(0, w - v.r.n),
    dePedidos,
  };
}

// ---------------------------------------------------------------------- Vista

/**
 * Siempre `textContent`: cliente y producto son datos ajenos.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string} [clase]
 * @param {string} [texto]
 * @returns {HTMLElementTagNameMap[K]}
 */
function crear(tag, clase, texto) {
  const n = document.createElement(tag);
  if (clase) n.className = clase;
  if (texto !== undefined) n.textContent = texto;
  return n;
}

/** @param {string} clase @param {string} texto @param {() => void} alTocar */
function boton(clase, texto, alTocar) {
  const b = crear('button', clase, texto);
  b.type = 'button';
  b.addEventListener('click', alTocar);
  return b;
}

/** @param {HTMLElement} n @param {string} texto oculto si está vacío */
function ponerTexto(n, texto) {
  if (n.textContent !== texto) n.textContent = texto;
  n.hidden = !texto;
}

/** @param {HTMLInputElement} campo @param {string} valor */
function ponerValor(campo, valor) {
  if (campo.value !== valor) campo.value = valor;
}

/** @param {string} id */
function crearCampo(id) {
  const c = crear('input', 'vb-campo');
  c.id = id;
  c.inputMode = 'numeric';
  c.autocomplete = 'off';
  // Tocar un "0" y escribir 10 no tiene que dar 100.
  c.addEventListener('focus', () => c.select());
  return c;
}

/**
 * Error de un renglón, atado al campo que lo causa.
 * @param {HTMLElement} nodo
 * @param {{ e?: HTMLInputElement, q: HTMLInputElement }} campos
 * @param {Renglon} r
 * @param {boolean} salio el usuario ya dejó el campo
 * @returns {boolean} si se muestra
 */
function pintarError(nodo, campos, r, salio) {
  const v = evaluar(r);
  // "4" camino a "45" no es un error todavía; los demás no se arreglan tipeando más.
  const mostrar = !v.ok && !!v.motivo && (salio || v.motivo !== 'SIN_PERMISO');
  const { x, y, libre } = r.fila;
  ponerTexto(
    nodo,
    !v.ok && v.motivo && v.campo && mostrar
      ? T.error(v.motivo, v.campo, { x, y, libre, e: leer(r.e) || 0 })
      : ''
  );
  for (const k of /** @type {const} */ (['e', 'q'])) {
    const campo = campos[k];
    if (!campo) continue;
    const malo = mostrar && !v.ok && v.campo === k;
    if (malo) {
      campo.setAttribute('aria-invalid', 'true');
      campo.setAttribute('aria-describedby', nodo.id);
    } else {
      campo.removeAttribute('aria-invalid');
      campo.removeAttribute('aria-describedby');
    }
  }
  return mostrar;
}

/** @typedef {{ nodo: HTMLElement, primero: HTMLInputElement|null, pintar: (r: Renglon, salio?: boolean) => void }} VistaFila */
/** @typedef {(sku: string, cambio: { e?: string|number, q?: string|number }) => void} AlCambiar */
/** @typedef {(sku: string) => void} AlSalir */

/**
 * Tarjeta de un producto repetido.
 * @param {Renglon} inicial
 * @param {string} id
 * @param {AlCambiar} alCambiar
 * @param {AlSalir} alSalir
 * @returns {VistaFila}
 */
function crearTarjeta(inicial, id, alCambiar, alSalir) {
  const { fila, puede, tope } = inicial;
  const { sku, x, y } = fila;
  const nodo = crear('section', 'vb-fila');
  nodo.setAttribute('aria-labelledby', `${id}-sku`);

  const arriba = crear('div', 'vb-arriba');
  const nombre = crear('div', 'vb-nombre');
  const h = crear('h3', 'vb-sku', sku);
  h.id = `${id}-sku`;
  nombre.append(h, crear('div', 'vb-desc', fila.desc));
  const estado = crear('span', 'vb-estado');
  arriba.append(nombre, estado);

  const cuenta = crear('div', 'vb-cuenta');
  for (const [rotulo, valor] of [
    [T.FIJOS.yaTiene, String(x)],
    [T.FIJOS.pideAhora, `+${y}`],
    [T.FIJOS.quedaria, String(x + y)],
  ]) {
    const n = crear('div', 'vb-n');
    n.append(crear('span', '', rotulo), crear('strong', '', valor));
    cuenta.append(n);
  }

  const cambio = crear('p', 'vb-aviso', T.FIJOS.filaCambio);
  const duplicado = crear('p', 'vb-aviso', T.FIJOS.posibleDuplicado);
  nodo.append(arriba, cuenta, cambio, duplicado);
  if (fila.p > 0 && fila.w > 0) nodo.append(crear('p', 'vb-info', T.desglose(fila.p, fila.w)));
  if (fila.asignadas > 0) nodo.append(crear('p', 'vb-info', T.asignadas(fila.asignadas)));
  if (tope > 0) nodo.append(crear('p', 'vb-info', T.hayStock(fila.libre)));
  const falta = recorte(inicial);
  if (falta) nodo.append(crear('p', 'vb-aviso', T.entregaRecortada(falta)));
  if (!puede) nodo.append(crear('p', 'vb-info', T.sinPermiso(x)));

  const controles = crear('div', 'vb-controles');
  const campos = crear('div', 'vb-campos');
  /** @param {'e'|'q'} k @param {string} rotulo */
  const agregarCampo = (k, rotulo) => {
    const caja = crear('div', 'vb-caja');
    const etiqueta = crear('label', '', rotulo);
    const campo = crearCampo(`${id}-${k}`);
    etiqueta.htmlFor = campo.id;
    campo.addEventListener('input', () => alCambiar(sku, { [k]: campo.value }));
    campo.addEventListener('blur', () => alSalir(sku));
    caja.append(etiqueta, campo);
    campos.append(caja);
    return campo;
  };
  const campoE = tope > 0 ? agregarCampo('e', T.FIJOS.entregar) : undefined;
  const campoQ = agregarCampo('q', T.FIJOS.dejar);
  campoQ.placeholder = '?';

  const rapidos = crear('div', 'vb-rapidos');
  const { desestimar, sumar } = atajos(inicial);
  const bDesestimar = boton('vb-btn', T.botonDesestimar(desestimar), () =>
    alCambiar(sku, desestimar)
  );
  const bSumar = boton('vb-btn', T.botonSumar(sumar), () => alCambiar(sku, sumar));
  rapidos.append(bDesestimar, bSumar);
  controles.append(campos, rapidos);

  const error = crear('p', 'vb-error');
  error.id = `${id}-error`;
  const explica = crear('p', 'vb-explica');
  nodo.append(controles, error, explica);

  return {
    nodo,
    primero: campoE || campoQ,
    pintar(r, salio = false) {
      const v = evaluar(r);
      if (campoE) ponerValor(campoE, r.e);
      ponerValor(campoQ, r.q);
      const conError = pintarError(error, { e: campoE, q: campoQ }, r, salio);
      nodo.classList.toggle('vb-lista', v.ok);
      estado.textContent = v.ok
        ? T.FIJOS.decidido
        : conError
          ? T.FIJOS.paraCorregir
          : T.FIJOS.faltaDecidir;
      cambio.hidden = !r.cambio;
      duplicado.hidden = v.ok || !fila.posibleDuplicado;
      bDesestimar.setAttribute(
        'aria-pressed',
        String(v.ok && v.e === desestimar.e && v.q === desestimar.q)
      );
      bSumar.setAttribute('aria-pressed', String(v.ok && v.e === sumar.e && v.q === sumar.q));
      ponerTexto(explica, T.resultado(detalle(r)));
    },
  };
}

/**
 * Renglón de "otros productos en backorder".
 * @param {Renglon} inicial
 * @param {string} id
 * @param {AlCambiar} alCambiar
 * @param {AlSalir} alSalir
 * @returns {VistaFila}
 */
function crearOtro({ fila, puede, cambio: cambioAntes }, id, alCambiar, alSalir) {
  const { sku, x } = fila;
  const nodo = crear('div', 'vb-otro');
  const nombre = crear('div', 'vb-nombre');
  // Vienen del más nuevo al más viejo.
  const fecha = fila.origenes.filter((o) => o.fecha).pop()?.fecha ?? null;
  const tiene = T.otroTiene(x, fecha);
  nombre.append(
    crear('div', 'vb-sku', sku),
    crear('div', 'vb-desc', fila.desc ? `${fila.desc} · ${tiene}` : tiene)
  );
  nodo.append(nombre);
  if (!puede) {
    nombre.append(
      crear('div', 'vb-desc', cambioAntes ? T.FIJOS.yaSoloLectura : T.FIJOS.soloLectura)
    );
    nodo.append(crear('strong', 'vb-fija', String(x)));
    return { nodo, primero: null, pintar() {} };
  }

  const cambio = crear('p', 'vb-aviso', T.FIJOS.filaCambio);
  const campo = crearCampo(`${id}-q`);
  campo.setAttribute('aria-label', `${T.FIJOS.dejar}, ${sku}`);
  campo.addEventListener('input', () => alCambiar(sku, { q: campo.value }));
  campo.addEventListener('blur', () => alSalir(sku));
  const bSacar = boton('vb-btn vb-sacar', '', () =>
    alCambiar(sku, { q: campo.value.trim() === '0' ? x : 0 })
  );
  const error = crear('p', 'vb-error');
  error.id = `${id}-error`;
  nodo.append(campo, bSacar, cambio, error);
  return {
    nodo,
    primero: campo,
    pintar(r, salio = false) {
      const cero = r.q.trim() === '0';
      ponerValor(campo, r.q);
      pintarError(error, { q: campo }, r, salio);
      nodo.classList.toggle('vb-cero', cero);
      cambio.hidden = !r.cambio;
      bSacar.textContent = cero ? T.FIJOS.volverCantidad : T.FIJOS.sacar;
      bSacar.setAttribute('aria-label', `${bSacar.textContent} ${sku}`);
    },
  };
}

/** @type {{ capa: HTMLElement, cerrar: (r: Salida|null) => void }|null} */
let abierta = null;

/**
 * Arma la pantalla y la muestra.
 * @param {Datos} data
 * @param {{ sinEntrega?: boolean, previas?: Previas }} opts
 * @param {(r: Salida|null) => void} alCerrar
 */
function montar(data, { sinEntrega, previas }, alCerrar) {
  let estado = estadoInicial(data, previas, { sinEntrega });
  /** @type {Map<string, VistaFila>} */
  const vistas = new Map();

  /** @param {string} sku */
  const renglonDe = (sku) => [...estado.repetidos, ...estado.otros].find((r) => r.fila.sku === sku);
  /** @param {string} sku @param {boolean} [salio] */
  const pintarFila = (sku, salio) => {
    const r = renglonDe(sku);
    if (r) vistas.get(sku)?.pintar(r, salio);
  };
  /** @type {AlCambiar} */
  const alCambiar = (sku, cambio) => {
    estado = cambiar(estado, sku, cambio);
    pintarFila(sku);
    pintarPie();
  };
  /** @type {AlSalir} */
  const alSalir = (sku) => pintarFila(sku, true);

  const capa = crear('div', 'vb-capa');
  const panel = crear('div', 'vb-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', 'vb-titulo');
  panel.setAttribute('aria-describedby', 'vb-bajada');
  // Tocar un espacio vacío deja el foco adentro.
  panel.tabIndex = -1;

  const cabeza = crear('header', 'vb-cabeza');
  const h = crear('h2', 'vb-titulo', T.titulo(data.clientName));
  h.id = 'vb-titulo';
  const bajada = crear('p', 'vb-bajada', T.bajada(estado.repetidos.length));
  bajada.id = 'vb-bajada';
  cabeza.append(h, bajada);

  const cuerpo = crear('div', 'vb-cuerpo');
  if (estado.cambiaron) {
    const aviso = crear('p', 'vb-cambiaron', T.FIJOS.cambiaron);
    aviso.setAttribute('role', 'status');
    cuerpo.append(aviso);
  }
  if (estado.repetidos.length) {
    const seccion = crear('div', 'vb-seccion');
    const todas = boton('vb-btn vb-enlace', T.FIJOS.desestimarTodas, () => {
      estado = desestimarTodas(estado);
      for (const r of estado.repetidos) vistas.get(r.fila.sku)?.pintar(r);
      pintarPie();
    });
    seccion.append(crear('h3', '', T.FIJOS.repetidos), todas);
    cuerpo.append(seccion);
  }
  estado.repetidos.forEach((r, i) => {
    const v = crearTarjeta(r, `vb-r${i}`, alCambiar, alSalir);
    vistas.set(r.fila.sku, v);
    v.pintar(r, true);
    cuerpo.append(v.nodo);
  });

  const ayuda = crear('small');
  if (estado.otros.length) {
    const otros = crear('details', 'vb-otros');
    const titulo = crear('summary', '', `${T.otrosTitulo(estado.otros.length)} `);
    titulo.append(ayuda);
    otros.append(titulo);
    let dibujados = false;
    // Pueden ser cientos: se dibujan recién al desplegar.
    const dibujar = () => {
      if (dibujados) return;
      dibujados = true;
      estado.otros.forEach((r, i) => {
        const v = crearOtro(r, `vb-o${i}`, alCambiar, alSalir);
        vistas.set(r.fila.sku, v);
        v.pintar(r, true);
        otros.append(v.nodo);
      });
    };
    otros.addEventListener('toggle', () => {
      if (otros.open) dibujar();
    });
    if (estado.otros.some((r) => r.cambio)) {
      dibujar();
      otros.open = true;
    }
    cuerpo.append(otros);
  }
  cuerpo.append(crear('p', 'vb-desc', T.FIJOS.resto));

  const pie = crear('footer', 'vb-pie');
  const suma = crear('div', 'vb-suma', T.FIJOS.total);
  const total = crear('strong');
  total.setAttribute('aria-live', 'polite');
  suma.append(total);
  const botones = crear('div', 'vb-botones');
  const bVolver = boton('vb-btn vb-volver', T.FIJOS.volver, () => cerrar(null));
  const bGuardar = boton('vb-btn vb-guardar', '', () => {
    if (resumen(estado).puedeGuardar) cerrar(salida(estado));
  });
  botones.append(bVolver, bGuardar);
  pie.append(suma, botones);

  panel.append(cabeza, cuerpo, pie);
  capa.append(panel);

  function pintarPie() {
    const { faltan, antes, despues, puedeGuardar } = resumen(estado);
    total.textContent = T.totales(antes, despues);
    bGuardar.textContent = T.botonGuardar(faltan);
    bGuardar.disabled = !puedeGuardar;
    const editables = estado.otros.filter((r) => r.puede);
    ayuda.textContent = T.otrosAyuda(
      editables.length > 0,
      editables.filter((r) => !evaluar(r).ok).length
    );
  }
  pintarPie();

  const focoPrevio = /** @type {HTMLElement|null} */ (document.activeElement);
  const desborde = document.body.style.overflow;
  const { scrollX, scrollY } = window;

  /** Con otra ventana encima (por ejemplo, la sesión vencida) no se toca el teclado. */
  const arriba = () =>
    capa.contains(document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2));

  /** @param {KeyboardEvent} ev */
  const alTeclado = (ev) => {
    if ((ev.key !== 'Escape' && ev.key !== 'Tab') || ev.isComposing || !arriba()) return;
    if (ev.key === 'Escape') {
      // Que no cierre también la ventana de abajo.
      ev.preventDefault();
      ev.stopPropagation();
      cerrar(null);
      return;
    }
    const enfocables = /** @type {HTMLElement[]} */ ([
      ...panel.querySelectorAll('button:not(:disabled), input, summary'),
    ]);
    const primero = enfocables[0];
    const ultimo = enfocables[enfocables.length - 1];
    const actual = document.activeElement;
    const afuera = !panel.contains(actual) || actual === panel;
    if (ev.shiftKey ? afuera || actual === primero : actual === ultimo || !panel.contains(actual)) {
      ev.preventDefault();
      (ev.shiftKey ? ultimo : primero).focus();
    }
  };

  /** @param {Salida|null} r */
  function cerrar(r) {
    if (abierta?.capa !== capa) return;
    abierta = null;
    document.removeEventListener('keydown', alTeclado, true);
    capa.remove();
    document.body.style.overflow = desborde;
    window.scrollTo(scrollX, scrollY);
    if (focoPrevio?.isConnected) focoPrevio.focus({ preventScroll: true });
    alCerrar(r);
  }

  abierta = { capa, cerrar };
  document.addEventListener('keydown', alTeclado, true);
  document.body.style.overflow = 'hidden';
  document.body.append(capa);

  // Al reabrir, va directo a lo que quedó sin decidir.
  const pendiente = estado.repetidos.find((r) => !evaluar(r).ok) || estado.repetidos[0];
  const vista = pendiente && vistas.get(pendiente.fila.sku);
  if (pendiente !== estado.repetidos[0]) vista?.nodo.scrollIntoView({ block: 'center' });
  (vista?.primero || bGuardar).focus({ preventScroll: true });
}

/**
 * Muestra los productos que el cliente ya tiene en backorder y espera la
 * decisión. No guarda nada: eso lo hace quien la abre.
 *
 * Con una ya abierta (doble toque) no apila otra: devuelve null, así la segunda
 * carga no se envía, y la primera sigue su curso.
 * @param {Datos} data lo que devuelve el servidor con `BO_DECISION_*`
 * @param {{ sinEntrega?: boolean, previas?: Previas }} [opts] `previas`: el
 *   resultado anterior, al reabrir después de un `BO_DECISION_STALE`
 * @returns {Promise<Salida|null>} null es "Volver al pedido"
 */
export function abrirValidarBackorder(data, opts = {}) {
  if (abierta?.capa.isConnected) return Promise.resolve(null);
  abierta?.cerrar(null);
  return new Promise((resolve) => montar(data, opts, resolve));
}
