// @ts-check
/**
 * Depósito NUR: lectura de la planilla de seguimiento.
 *
 * Las columnas se ubican por bloque y encabezado, nunca por letra: NUR agrega
 * y mueve columnas, y hay encabezados repetidos en distintos bloques. Si algo
 * no se puede ubicar sin dudas, no se lee nada.
 */
import { estadoDe } from './deposito-nur-estado-core.js';

/** @typedef {import('./deposito-nur-estado-core.js').Salida} Salida */
/** `noLeidos`: fechas que están cargadas pero no se entienden. */
/** @typedef {Salida & {noLeidos?: string[]}} SalidaLeida */
/** @typedef {{ok: true, primeraFila: number, columnas: Record<string, number>}} Ubicadas */
/** @typedef {Ubicadas | {ok: false, faltan: string[]}} Ubicacion */
/** @typedef {{fila: number, motivo: string, valor?: string}} Aviso */
/**
 * @typedef {Object} RemitoLeido
 * @property {string} remito
 * @property {string | null} categoria
 * @property {string | null} transportista
 * @property {SalidaLeida | null} salida
 * @property {SalidaLeida | null} segundaSalida
 */

const BLOQUE_SETUP = 'STATUS SISTEMA';
const BLOQUE_CIC = 'CIC';

/** Compara sin mayúsculas, acentos ni espacios de más. @param {unknown} v */
const clave = (v) =>
  String(v ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();

/**
 * Seguimiento: fila 1 bloques, fila 2 encabezados.
 * @type {Array<{campo: string, encabezado: string, bloque?: string}>}
 */
const SEGUIMIENTO = [
  { campo: 'categoria', encabezado: 'Categoria' },
  { campo: 'remito', encabezado: 'Numero Pedido' },
  { campo: 'recibido', encabezado: 'Fecha y hora recepcion' },
  { campo: 'estado', encabezado: 'Estado', bloque: BLOQUE_SETUP },
  { campo: 'conforme', encabezado: 'Fecha conforme', bloque: BLOQUE_CIC },
];

/** Datos Entregas: una fila por remito, sin bloques. Cada campo, sus nombres posibles. */
/** @type {Array<[string, string[]]>} */
const ENTREGAS = [
  ['remito', ['Numero Pedido', 'Remito', 'Nro Remito', 'Numero Remito']],
  ['despacho', ['Despacho inicial']],
  ['entrega', ['Entrega final']],
  ['transportista', ['Transportista final']],
];

/**
 * @param {unknown[][]} filas
 * @returns {Ubicacion}
 */
function ubicarSeguimiento([filaBloques = [], filaTitulos = []]) {
  const titulos = filaTitulos.map(clave);
  // Un título de bloque combinado llega solo en su primera celda.
  /** @type {string[]} */
  const bloques = [];
  let actual = '';
  for (let i = 0; i < Math.max(titulos.length, filaBloques.length); i++) {
    actual = clave(filaBloques[i]) || actual;
    bloques.push(actual);
  }
  /** @type {Record<string, number>} */
  const columnas = {};
  /** @type {string[]} */
  const faltan = [];
  /** @param {string} campo @param {string} nombre @param {number[]} donde */
  const anotar = (campo, nombre, donde) => {
    if (donde.length === 1) columnas[campo] = donde[0];
    else faltan.push(donde.length ? `${nombre} (repetido)` : nombre);
  };
  /** @param {string} encabezado @param {string} [bloque] */
  const buscar = (encabezado, bloque) =>
    titulos.flatMap((t, i) =>
      t === clave(encabezado) && (!bloque || bloques[i] === bloque) ? i : []
    );

  for (const { campo, encabezado, bloque } of SEGUIMIENTO) {
    anotar(campo, bloque ? `${bloque} / ${encabezado}` : encabezado, buscar(encabezado, bloque));
  }
  // El primer despacho es la "Fecha" del bloque de SETUP o, si no hay, la del
  // bloque que le sigue. Las demás "Fecha" son de otra cosa.
  let fechas = buscar('Fecha', BLOQUE_SETUP);
  if (!fechas.length && columnas.estado !== undefined) {
    const siguiente = bloques.slice(columnas.estado).find((b) => b !== BLOQUE_SETUP);
    if (siguiente && siguiente !== BLOQUE_CIC) fechas = buscar('Fecha', siguiente);
  }
  anotar('despacho', 'Fecha del primer despacho', fechas);
  return faltan.length ? { ok: false, faltan } : { ok: true, primeraFila: 3, columnas };
}

/**
 * @param {unknown[][]} filas
 * @returns {Ubicacion}
 */
function ubicarEntregas(filas) {
  /** @type {string[]} */
  let faltan = ENTREGAS.map(([, nombres]) => nombres[0]);
  for (let f = 0; f < filas.length; f++) {
    const titulos = (filas[f] || []).map(clave);
    /** @type {Record<string, number>} */
    const columnas = {};
    /** @type {string[]} */
    const acaFaltan = [];
    for (const [campo, nombres] of ENTREGAS) {
      const donde = titulos.flatMap((t, i) => (nombres.some((n) => clave(n) === t) ? i : []));
      if (donde.length === 1) columnas[campo] = donde[0];
      else acaFaltan.push(donde.length ? `${nombres[0]} (repetido)` : nombres[0]);
    }
    if (!acaFaltan.length) return { ok: true, primeraFila: f + 2, columnas };
    if (acaFaltan.length < faltan.length) faltan = acaFaltan;
  }
  return { ok: false, faltan };
}

/**
 * @param {'seguimiento' | 'entregas'} hoja
 * @param {unknown[][]} primerasFilas
 * @returns {Ubicacion} `primeraFila`: primera fila con datos, contando desde 1.
 */
export function ubicarColumnas(hoja, primerasFilas) {
  return hoja === 'entregas' ? ubicarEntregas(primerasFilas) : ubicarSeguimiento(primerasFilas);
}

/**
 * Grilla completa (por ejemplo, un .xlsx) → filas con solo las columnas ubicadas.
 * @param {Pick<Ubicadas, 'primeraFila' | 'columnas'>} ubicadas
 * @param {unknown[][]} grilla
 * @returns {Array<Record<string, unknown>>}
 */
export function filasDesdeGrilla({ primeraFila, columnas }, grilla) {
  return grilla
    .slice(primeraFila - 1)
    .map((f) => Object.fromEntries(Object.entries(columnas).map(([campo, i]) => [campo, f[i]])));
}

/** Día 0 de las planillas: 30/12/1899. */
const DIA_CERO = Date.UTC(1899, 11, 30);
/** Argentina es UTC-3 todo el año. */
const ART_MS = 3 * 3600000;

/** @param {number} ms hora de Argentina como si fuera UTC */
function aIso(ms) {
  const anio = new Date(ms).getUTCFullYear();
  return anio >= 2020 && anio <= 2040 ? new Date(ms + ART_MS).toISOString() : null;
}

/**
 * Número de planilla o texto día/mes/año, con o sin hora. Nunca mes/día.
 * @param {unknown} valor
 * @returns {string | null}
 */
export function leerFecha(valor) {
  if (typeof valor === 'number') {
    return Number.isFinite(valor) ? aIso(DIA_CERO + Math.round(valor * 86400) * 1000) : null;
  }
  if (typeof valor !== 'string') return null;
  const texto = valor.trim().toLowerCase();
  const m =
    /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:[ ,t]+(.+))?$/.exec(texto) ||
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ ,t]+(.+))?$/.exec(texto);
  if (!m) return null;
  const alReves = m[1].length === 4;
  const dia = Number(alReves ? m[3] : m[1]);
  const mes = Number(m[2]);
  const anio = Number(alReves ? m[1] : m[3]);
  let hora = 0;
  let min = 0;
  let seg = 0;
  if (m[4]) {
    const h = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(?:([ap])\.?\s*m\.?)?$/.exec(m[4]);
    if (!h) return null;
    hora = Number(h[1]);
    min = Number(h[2]);
    seg = Number(h[3] || 0);
    if (h[4]) hora = (hora % 12) + (h[4] === 'p' ? 12 : 0);
    if (hora > 23 || min > 59 || seg > 59) return null;
  }
  const ms = Date.UTC(anio < 100 ? 2000 + anio : anio, mes - 1, dia, hora, min, seg);
  const d = new Date(ms);
  if (d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) return null;
  return aIso(ms);
}

/**
 * Número de remito. Los de 7 dígitos que empiezan con 7 son una segunda salida
 * del mismo remito (el 7 va delante de los 6 dígitos).
 * @param {unknown} valor
 * @returns {{remito: string, segunda: boolean} | null}
 */
export function leerRemito(valor) {
  const m = /^(?:[a-z]?\s*\d{1,5}\s*-\s*)?0*(\d{5,7})$/i.exec(String(valor ?? '').trim());
  if (!m) return null;
  const n = m[1];
  if (n.length < 7) return { remito: n, segunda: false };
  return n[0] === '7' ? { remito: String(Number(n.slice(1))), segunda: true } : null;
}

/** @param {unknown} v */
const texto = (v) => String(v ?? '').trim();
/** @param {Record<string, unknown>} f */
const vacia = (f) => Object.values(f).every((v) => texto(v) === '');

/**
 * Une las dos hojas en un remito por número.
 * @param {Array<Record<string, unknown>>} seguimiento
 * @param {Array<Record<string, unknown>>} entregas
 * @returns {{remitos: Map<string, RemitoLeido>, avisos: Aviso[]}}
 */
export function juntarFilas(seguimiento, entregas) {
  /** @type {Aviso[]} */
  const avisos = [];
  /** @type {Map<string, Record<string, unknown>>} */
  const porEntrega = new Map();
  for (const f of entregas) {
    const n = leerRemito(f.remito);
    if (!n) continue;
    const id = `${n.remito}|${n.segunda}`;
    const junta = porEntrega.get(id) || {};
    for (const [campo, v] of Object.entries(f)) if (texto(v)) junta[campo] = v;
    porEntrega.set(id, junta);
  }
  /** @type {Map<string, {fila: number, n: {remito: string, segunda: boolean}, datos: Record<string, unknown>}>} */
  const porSalida = new Map();
  seguimiento.forEach((f, fila) => {
    if (vacia(f)) return;
    const n = leerRemito(f.remito);
    if (!n) {
      avisos.push({ fila, motivo: 'remito ilegible' });
      return;
    }
    const id = `${n.remito}|${n.segunda}`;
    const previo = porSalida.get(id);
    if (!previo) {
      porSalida.set(id, { fila, n, datos: { ...f } });
      return;
    }
    avisos.push({ fila, motivo: 'repetido' });
    for (const [campo, v] of Object.entries(f)) if (texto(v)) previo.datos[campo] = v;
  });

  /** @type {Map<string, RemitoLeido>} */
  const remitos = new Map();
  for (const [id, { fila, n, datos }] of porSalida) {
    const entrega = porEntrega.get(id) || {};
    /** @type {string[]} */
    const noLeidos = [];
    /** La primera fecha que se entienda. @param {string} destino @param {Array<[Record<string, unknown>, string]>} fuentes */
    const fecha = (destino, fuentes) => {
      let ilegible = false;
      for (const [de, campo] of fuentes) {
        const iso = leerFecha(de[campo]);
        if (iso) return iso;
        if (texto(de[campo]).length > 1) {
          ilegible = true;
          avisos.push({ fila, motivo: 'fecha ilegible', valor: campo });
        }
      }
      if (ilegible) noLeidos.push(destino);
      return null;
    };
    const despachadoEl = fecha('despachadoEl', [
      [entrega, 'despacho'],
      [datos, 'despacho'],
    ]);
    const entregadoEl = fecha('entregadoEl', [
      [entrega, 'entrega'],
      [datos, 'conforme'],
    ]);
    const { estado, desconocido } = estadoDe({ setup: datos.estado, despachadoEl, entregadoEl });
    if (desconocido) avisos.push({ fila, motivo: 'estado desconocido', valor: desconocido });
    /** @type {SalidaLeida} */
    const salida = {
      estado,
      recibidoEl: fecha('recibidoEl', [[datos, 'recibido']]),
      despachadoEl,
      entregadoEl,
    };
    if (noLeidos.length) salida.noLeidos = noLeidos;
    const r = remitos.get(n.remito) || {
      remito: n.remito,
      categoria: null,
      transportista: null,
      salida: null,
      segundaSalida: null,
    };
    r[n.segunda ? 'segundaSalida' : 'salida'] = salida;
    r.categoria = r.categoria || texto(datos.categoria).toUpperCase().slice(0, 5) || null;
    r.transportista = texto(entrega.transportista).slice(0, 80) || r.transportista;
    remitos.set(n.remito, r);
  }
  return { remitos, avisos };
}
