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
 *   ahora: () => number,
 * }} Deps
 */

/**
 * Un envío que puede repetirse. `orderNumber` es el del primero: cada intento
 * reserva otro. `entregas` y `productos`: todo lo que se mandó, porque no se
 * sabe cuál de los intentos se guardó. `guardado`: los productos que seguro se
 * guardaron; desde ahí solo valen esos.
 * @typedef {{ requestId: string, orderNumber: unknown, enviado: number, dudoso: boolean,
 *   guardado: string|null, entregas: Set<string>, productos: Set<string> }} Envio
 */

const AVISO_MS = 5000;
const VENCE_MS = 15 * 60_000;
/** El servidor cortó antes de guardar. */
const SIN_ACCESO = new Set(['unauthenticated', 'permission-denied']);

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
    // Sin filas no hay qué preguntar; dos inválidas seguidas no se arreglan preguntando.
    if (!codigo.startsWith('BO_DECISION_') || !r.data?.repetidos || invalidas > 1) return r;
    if (codigo !== 'BO_DECISION_REQUIRED') avisar(T.FIJOS.revisarNumeros, AVISO_MS);
    const decidido = await abrirPantalla(r.data, previas);
    if (!decidido) return null;
    previas = decidido;
    extra = { ...extra, ...decidido };
  }
}

/** @param {any} payload */
const productosDe = (payload) =>
  JSON.stringify(
    dedupeLinesByCode(payload.items).lines.map((/** @type {any} */ it) => [it.code, it.qty])
  );

/** @param {any} payload */
const entregaDe = ({ deliveryMethod, deliveryDetails, observaciones }) =>
  JSON.stringify([deliveryMethod || '', deliveryDetails || {}, observaciones || '']);

/**
 * Reconoce la misma carga al repetirla. Un pedido que vuelve a espera es
 * siempre la misma, aunque le cambien los productos: solo puede volver una vez.
 * @param {any} payload @param {string} sourceLabel @param {unknown} excluirPedidoId
 */
const huella = (payload, sourceLabel, excluirPedidoId) =>
  excluirPedidoId
    ? `pedido:${excluirPedidoId}`
    : JSON.stringify([
        payload.clientCardCode || '',
        payload.clientName || '',
        sourceLabel,
        productosDe(payload),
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
  /** @type {string|null} huella de la carga que se está guardando */
  let enCurso = null;
  /**
   * Envíos sin respuesta, y los de "volver a espera" ya guardados: hasta que se
   * borre el pedido, repetirlo tiene que dar la misma orden.
   * @type {Map<string, Envio>}
   */
  const envios = new Map();

  /** @param {string} clave @param {any} payload @param {boolean} vence @returns {Envio} */
  function envioDe(clave, payload, vence) {
    const previo = envios.get(clave);
    if (previo && !(vence && deps.ahora() - previo.enviado >= VENCE_MS)) return previo;
    const nuevo = {
      requestId: deps.nuevoId(),
      orderNumber: payload.orderNumber,
      enviado: deps.ahora(),
      dudoso: false,
      guardado: null,
      entregas: new Set(),
      productos: new Set(),
    };
    envios.set(clave, nuevo);
    return nuevo;
  }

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

  /**
   * @param {any} payload @param {string} sourceLabel @param {string} clave
   * @param {string|undefined} excluirPedidoId
   */
  async function porServidor(payload, sourceLabel, clave, excluirPedidoId) {
    preparar(payload);
    const envio = envioDe(clave, payload, !excluirPedidoId);
    envio.entregas.add(entregaDe(payload));
    const productos = productosDe(payload);
    const cambiados = !envio.productos.has(productos);
    envio.productos.add(productos);
    const base = {
      requestId: envio.requestId,
      sourceLabel,
      ...(excluirPedidoId && { excluirPedidoId }),
      orden: {
        ...tomar({ ...payload, orderNumber: envio.orderNumber }, CAMPOS_ORDEN),
        items: payload.items.map((/** @type {any} */ it) => tomar(it, CAMPOS_ITEM)),
      },
    };

    /** Un intento anterior sin respuesta, o ya guardado, no se olvida. */
    const previoVale = () => envio.dudoso || envio.guardado !== null;
    /** @param {Record<string, any>} extra */
    const enviar = async (extra) => {
      envio.enviado = deps.ahora();
      const respuesta = await deps.llamar({ ...base, ...extra });
      if (typeof respuesta?.ok !== 'boolean') throw new Error('respuesta vacía');
      return respuesta;
    };
    let r;
    try {
      r = await decidirYReenviar(enviar, deps, { UNIFICAR_REQUERIDO: unificar });
    } catch (e) {
      deps.registrarFallo(e, sourceLabel);
      const codigo = String(/** @type {any} */ (e)?.code || '').replace('functions/', '');
      if (SIN_ACCESO.has(codigo)) {
        if (!previoVale()) envios.delete(clave);
        deps.mostrarError(T.FIJOS.sinAcceso);
      } else {
        // Pudo haberse guardado: al repetir va el mismo envío y no se duplica.
        envio.dudoso = true;
        deps.mostrarError(T.FIJOS.sinRespuesta);
      }
      return cancelada();
    }
    if (r?.ok && excluirPedidoId) {
      if (r.repetida !== true) envio.guardado = productos;
      // La validación corta antes de buscar el envío anterior.
    } else if (r?.errorCode !== 'VALIDATION_ERROR' || !previoVale()) envios.delete(clave);
    if (!r) return cancelada();
    if (!r.ok) {
      deps.mostrarError((CON_MENSAJE.has(r.errorCode) && r.message) || T.FIJOS.noSeGuardo);
      return cancelada();
    }
    const repetida = r.repetida === true;
    // Sin orden no quedó ninguna entrega que corregir.
    const entregaDistinta = repetida && !r.sinOrden && envio.entregas.size > 1;
    if (entregaDistinta) deps.mostrarError(T.FIJOS.entregaAnterior);
    const orden = r.unified ? r.targetOrderNumber : envio.orderNumber;
    const avisoConCambios = r.sinOrden
      ? T.FIJOS.movidaSinOrdenConCambios
      : T.movidaConCambios(orden);
    const otros = envio.guardado === null ? envio.productos.size > 1 : envio.guardado !== productos;
    if (excluirPedidoId && repetida && otros) {
      // El pedido tiene la única copia de los cambios: no se puede borrar.
      deps.mostrarError(avisoConCambios);
      // Estos seguro no se guardaron: si vuelve a los de antes, se completa.
      if (cambiados) envio.productos.delete(productos);
      return cancelada();
    }
    // Al volver a espera, repetir solo termina el movimiento.
    const aviso =
      repetida && !r.sinOrden && !excluirPedidoId
        ? T.yaGuardada(orden)
        : T.cargaGuardada({ ...r, orderNumber: envio.orderNumber });
    return {
      docRef: r.waitlistId ? deps.refDe(r.waitlistId) : null,
      unified: r.unified,
      cancelled: false,
      absorbedOrderNumbers: r.absorbedOrderNumbers,
      targetOrderNumber: r.targetOrderNumber,
      sinOrden: r.sinOrden,
      viaServidor: true,
      repetida,
      entregaDistinta,
      aviso,
      avisoMs: AVISO_MS,
      // "Volver a espera": quien llamó todavía tiene que borrar el pedido.
      ...(excluirPedidoId && { avisoSinBorrar: T.FIJOS.pedidoSinBorrar, avisoConCambios }),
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
      envios.clear();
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
      const clave = huella(payload, sourceLabel, opts?.excluirPedidoId);
      if (enCurso !== null) {
        // Doble toque: sigue la primera, sin decir nada.
        if (clave !== enCurso) deps.avisar(T.FIJOS.otraEnCurso, AVISO_MS);
        return cancelada();
      }
      enCurso = clave;
      try {
        return await porServidor(payload, sourceLabel, clave, opts?.excluirPedidoId);
      } finally {
        enCurso = null;
      }
    },
  };
}
