// @ts-check
/**
 * Conecta las cargas con la validación de backorder del servidor.
 *
 * Todo lo externo (función, pantalla, preguntas, avisos) llega por `deps`:
 * importar el módulo no toca window ni document. Lo arma src/main.js.
 */
import * as T from '../pure/backorder-carga-texts.js';
import { dedupeLinesByCode } from '../pure/unificar-ordenes.js';
import { formatWaitlistForConfirm } from '../pure/waitlist-unique-per-client.js';

/** @typedef {import('./validar-backorder.js').Datos} Datos */
/** @typedef {import('./validar-backorder.js').Salida} Salida */
/**
 * @typedef {{
 *   leerModo: () => Promise<unknown>,
 *   actual: (payload: any, sourceLabel: string, opts?: any) => Promise<any>,
 *   llamar: (envio: any) => Promise<any>,
 *   abrirPantalla: (data: Datos, previas?: Salida) => Promise<Salida|null>,
 *   enriquecer: (payload: any) => void,
 *   leerOrden: (id: string) => Promise<any>,
 *   preguntaUnificar: (orden: string, otras: number) => string,
 *   confirmar: (texto: string) => boolean,
 *   avisar: (texto: string, ms?: number) => void,
 *   mostrarError: (texto: string) => void,
 *   registrarFallo: (e: unknown, sourceLabel: string) => void,
 *   refDe: (id: string) => any,
 *   nuevoId: () => string,
 * }} Deps
 */

const AVISO_MS = 5000;

/** Lo que acepta la función (ver `leerEntrada`); lo demás lo pone el servidor. */
const CAMPOS_ORDEN = [
  'clientName',
  'clientProvince',
  'clientLocality',
  'clientCardCode',
  'vendorAssigned',
  'ownerVendor',
  'assignedVendorUid',
  'assignedVendorEmail',
  'assignedVendorReason',
  'ownerDisplayName',
  'orderNumber',
  'deliveryMethod',
  'deliveryDetails',
  'observaciones',
  'source',
  'fromPedidoFsId',
  'fromPedidoMonth',
  'fromBorrador',
];
const CAMPOS_ITEM = [
  'code',
  'desc',
  'qty',
  'precio',
  'firstStockTotal',
  'firstBackorder',
  'firstDisponible',
];
/** Rechazos cuyo mensaje ya está escrito para el usuario. */
const CON_MENSAJE = new Set(['VALIDATION_ERROR', 'PERMISSION_DENIED', 'INTERNO_FUERA_DE_PAREJA']);

/** @param {any} origen @param {string[]} campos */
const tomar = (origen, campos) =>
  Object.fromEntries(campos.filter((k) => origen[k] !== undefined).map((k) => [k, origen[k]]));

/**
 * Envía, y mientras el servidor pida algo lo resuelve con el usuario y reenvía
 * lo mismo con lo decidido. Sirve para toda función que responda `BO_DECISION_*`.
 * @param {(extra: Record<string, any>) => Promise<any>} enviar
 * @param {Pick<Deps, 'abrirPantalla'|'avisar'>} deps
 * @param {Record<string, (data: any) => Promise<Record<string, any>|null>>} [preguntas]
 *   otras respuestas que se resuelven preguntando: devuelven lo que se agrega al
 *   reenvío, o null si el usuario cancela
 * @returns {Promise<any>} la respuesta definitiva; null si el usuario canceló
 */
export async function decidirYReenviar(enviar, { abrirPantalla, avisar }, preguntas = {}) {
  /** @type {Record<string, any>} */
  let extra = {};
  /** @type {Salida|undefined} */
  let previas;
  let invalidas = 0;
  for (;;) {
    const r = await enviar(extra);
    const codigo = r?.ok === false ? String(r.errorCode) : '';
    invalidas = codigo === 'BO_DECISION_INVALID' ? invalidas + 1 : 0;
    const preguntar = preguntas[codigo];
    if (preguntar) {
      const mas = await preguntar(r.data);
      if (!mas) return null;
      extra = { ...extra, ...mas };
      continue;
    }
    // Dos inválidas seguidas no se arreglan volviendo a preguntar.
    if (!codigo.startsWith('BO_DECISION_') || !r.data || invalidas > 1) return r;
    if (codigo !== 'BO_DECISION_REQUIRED') avisar(T.FIJOS.revisarNumeros, AVISO_MS);
    const decidido = await abrirPantalla(r.data, previas);
    if (!decidido) return null;
    previas = decidido;
    extra = { ...extra, ...decidido };
  }
}

/**
 * Reconoce la misma carga al repetirla después de un corte.
 * @param {any} payload @param {string} sourceLabel @param {unknown} excluirPedidoId
 */
const huella = (payload, sourceLabel, excluirPedidoId) =>
  JSON.stringify([
    payload.clientCardCode || '',
    payload.clientName || '',
    sourceLabel,
    excluirPedidoId || '',
    payload.items.map((/** @type {any} */ it) => [it.code, it.qty]),
  ]);

/** Nada guardado: quien llamó conserva la carga como está. */
const cancelada = () => ({
  docRef: null,
  unified: false,
  cancelled: true,
  absorbedOrderNumbers: [],
  sinOrden: false,
});

/**
 * Guardar en lista de espera. Con el interruptor apagado usa el camino actual
 * tal cual; prendido, la función del servidor.
 * @param {Deps} deps
 */
export function crearCargaEspera(deps) {
  let activo = false;
  let sesion = 0;
  let enCurso = false;
  /**
   * Envíos sin respuesta. Se recuerda el número de orden porque cada intento
   * reserva otro, y el que vale es el del primero.
   * @type {Map<string, { requestId: string, orderNumber: unknown }>}
   */
  const sinConfirmar = new Map();

  /** @param {{ waitlistId: string, orderNumber: unknown, otras: number }} data */
  async function unificar({ waitlistId, orderNumber, otras }) {
    const orden = await deps.leerOrden(waitlistId).catch(() => null);
    const nombre = orden ? formatWaitlistForConfirm(orden) : `ORDEN ${orderNumber || '?'}`;
    return deps.confirmar(deps.preguntaUnificar(nombre, otras))
      ? { unificarCon: waitlistId }
      : null;
  }

  /** @param {any} payload */
  function preparar(payload) {
    try {
      deps.enriquecer(payload);
    } catch {
      // Igual que hoy: sin vendedor resuelto se guarda lo que trae la carga.
    }
    const { lines, dedupedCount } = dedupeLinesByCode(payload.items);
    payload.items = lines;
    if (dedupedCount > 0) deps.avisar(T.fusionadas(dedupedCount));
  }

  /** @param {any} payload @param {string} sourceLabel @param {any} opts */
  async function porServidor(payload, sourceLabel, { excluirPedidoId } = /** @type {any} */ ({})) {
    preparar(payload);
    const clave = huella(payload, sourceLabel, excluirPedidoId);
    const envio = sinConfirmar.get(clave) || {
      requestId: deps.nuevoId(),
      orderNumber: payload.orderNumber,
    };
    sinConfirmar.set(clave, envio);
    const base = {
      requestId: envio.requestId,
      sourceLabel,
      ...(excluirPedidoId && { excluirPedidoId }),
      orden: {
        ...tomar({ ...payload, orderNumber: envio.orderNumber }, CAMPOS_ORDEN),
        items: payload.items.map((/** @type {any} */ it) => tomar(it, CAMPOS_ITEM)),
      },
    };

    /** @param {Record<string, any>} extra */
    const enviar = async (extra) => {
      const respuesta = await deps.llamar({ ...base, ...extra });
      if (typeof respuesta?.ok !== 'boolean') throw new Error('respuesta vacía');
      return respuesta;
    };
    let r;
    try {
      r = await decidirYReenviar(enviar, deps, { UNIFICAR_REQUERIDO: unificar });
    } catch (e) {
      // Pudo haberse guardado: al repetir va el mismo envío y no se duplica.
      deps.registrarFallo(e, sourceLabel);
      deps.mostrarError(T.FIJOS.sinRespuesta);
      return cancelada();
    }
    sinConfirmar.delete(clave);
    if (!r) return cancelada();
    if (!r.ok) {
      deps.mostrarError((CON_MENSAJE.has(r.errorCode) && r.message) || T.FIJOS.noSeGuardo);
      return cancelada();
    }
    return {
      docRef: r.waitlistId ? deps.refDe(r.waitlistId) : null,
      unified: r.unified,
      cancelled: false,
      absorbedOrderNumbers: r.absorbedOrderNumbers,
      targetOrderNumber: r.targetOrderNumber,
      sinOrden: r.sinOrden,
      viaServidor: true,
      aviso: T.cargaGuardada({ ...r, orderNumber: envio.orderNumber }),
      avisoMs: AVISO_MS,
      // "Volver a espera": quien llamó todavía tiene que borrar el pedido.
      ...(excluirPedidoId && { avisoSinBorrar: T.FIJOS.pedidoSinBorrar }),
    };
  }

  return {
    /**
     * Lee el interruptor una vez por sesión. Mientras no se sepa, vale apagado.
     * @param {boolean} hayUsuario
     */
    async iniciarSesion(hayUsuario) {
      const propia = ++sesion;
      activo = false;
      sinConfirmar.clear();
      if (!hayUsuario) return;
      const modo = await deps.leerModo().catch(() => null);
      if (propia === sesion) activo = modo === 'pantalla' || modo === 'exigir';
    },
    activa: () => activo,
    /**
     * @param {any} payload
     * @param {string} sourceLabel
     * @param {{ batch?: any, excluirPedidoId?: string }} [opts]
     */
    async guardar(payload, sourceLabel, opts) {
      if (!activo || opts?.batch) return deps.actual(payload, sourceLabel, opts);
      // Doble toque: sigue la primera.
      if (enCurso) return cancelada();
      enCurso = true;
      try {
        return await porServidor(payload, sourceLabel, opts);
      } finally {
        enCurso = false;
      }
    },
  };
}
