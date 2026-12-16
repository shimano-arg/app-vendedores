// @ts-check
/**
 * Confirmar un pedido (directo o desde la lista de espera) y Generar Backorder
 * con la validación de backorder del servidor.
 *
 * Todo lo externo llega por `deps`: importar el módulo no toca window ni
 * document. Lo arma src/main.js y lo llama index.html solo si está activo.
 */
import { normSku, resolver, skuDe } from '../pure/backorder-carga.js';
import * as T from '../pure/backorder-carga-texts.js';
import { MENSAJES_VENDEDOR } from '../pure/mensajes-vendedor.js';
import { dedupeLinesByCode } from '../pure/unificar-ordenes.js';
import { decidirYReenviar } from './validar-backorder-cargas.js';

/** @typedef {import('./validar-backorder.js').Datos} Datos */
/** @typedef {import('./validar-backorder.js').Decision} Decision */
/** @typedef {import('./validar-backorder.js').Salida} Salida */
/**
 * @typedef {{
 *   activa: () => boolean,
 *   enviar: (docData: any) => Promise<any>,
 *   abrirPantalla: (data: Datos, opts: { sinEntrega: boolean, previas?: Salida }) => Promise<Salida|null>,
 *   esperar: (texto: string|null) => void,
 *   avisar: (texto: string, ms?: number) => void,
 *   mostrarError: (texto: string) => void,
 *   confirmar: (texto: string) => boolean,
 *   recargar: () => void,
 *   registrarFallo: (e: unknown) => void,
 *   nuevoId: () => string,
 * }} Deps
 *
 * Un pedido que se intentó y no se sabe guardado. `dudoso`: algún intento quedó
 * sin respuesta, y todavía puede guardarse; `sinBuscar`: además, desde entonces
 * el servidor no llegó a buscarlo. `numeros`: los que llevaban esos intentos.
 * `productos` y `datos`: todo lo mandado. `deLaOrden`: productos de la orden en
 * espera. `suelto`: el borrador ya no existe; queda solo para no cargar dos veces.
 * @typedef {{ draftId: string, orderNumber: unknown, waitlistOrigenId: string|null, source: unknown,
 *   deLaOrden: string[]|undefined, huella: string, dudoso: boolean, sinBuscar: boolean, suelto: boolean,
 *   numeros: Set<unknown>, productos: Set<string>, datos: Set<string> }} Envio
 *
 * `no`: no se guardó y ya se avisó. `version`: la app ya pidió actualizar.
 * `cambios`: se había guardado antes, con otros productos; el borrador se conserva.
 * `suelto`: mientras se enviaba, el borrador se borró o se reemplazó. `ordenCerrada`:
 * la orden en espera ya se había procesado.
 * @typedef {{ suelto?: true, ordenCerrada?: true } & ({ estado: 'no'|'ocupado'|'version' }
 *   | { estado: 'guardado'|'cambios', pedidoId: string|null, sinPedido: boolean, orderNumber: unknown,
 *       lines: any[], absorptions: any[], boAbsorbedTotal: number })} Resultado
 */

const AVISO_MS = 5000;
/** Pudo haberse guardado. El SDK informa un corte de red como `internal`. */
const SIN_RESPUESTA = new Set([
  'SIN_RESPUESTA',
  'INTERNAL',
  'UNKNOWN',
  'CONTENTION_RETRY_EXHAUSTED',
]);
/**
 * Rechazos posteriores a buscar el envío anterior: hasta ahí no se había
 * guardado. El resto (validación, permisos, versión) puede cortar antes.
 */
const YA_BUSCO = new Set([
  'BO_DECISION_REQUIRED',
  'BO_DECISION_STALE',
  'BO_DECISION_INVALID',
  'STOCK_CHANGED',
  'SNAPSHOT_TOO_OLD',
  'CLIENT_HAS_OPEN_WAITLIST',
  'WAITLIST_YA_CERRADA',
]);

/**
 * Renglones de Generar Backorder con lo decidido: los de cada SKU pasan a sumar
 * `n`. Se saca primero de backorder y después de lo asignado; en 0 no van.
 * @param {any[]} lineas
 * @param {Decision[]} decisiones
 * @param {Datos} datos las filas sobre las que se decidió
 * @returns {any[]}
 */
export function recortarArmadas(lineas, decisiones, { repetidos, puedeBajar }) {
  const filas = new Map(repetidos.map((f) => [f.sku, f]));
  /** @type {Map<string, number>} */
  const quedan = new Map();
  for (const { sku, e, q } of decisiones) {
    const f = filas.get(normSku(sku));
    if (!f) continue;
    const { p, w, y, libre } = f;
    const r = resolver({ p, w, y, e, q, libre, puedeBajar: puedeBajar[f.sku] === true });
    if (r.ok) quedan.set(f.sku, r.n);
  }
  /** @type {Map<any, number>} */
  const cantidades = new Map();
  for (const estado of ['ASIG', 'BO']) {
    for (const l of lineas) {
      const resto = quedan.get(skuDe(l));
      if (l.state !== estado || resto === undefined) continue;
      const qty = Math.min(Number(l.qty) || 0, resto);
      quedan.set(skuDe(l), resto - qty);
      cantidades.set(l, qty);
    }
  }
  return lineas.flatMap((l) => {
    const qty = cantidades.get(l);
    if (qty === undefined) return [l];
    return qty > 0 ? [{ ...l, qty, qtyOpen: qty }] : [];
  });
}

/**
 * Si el borrador todavía tiene algo de la orden en espera de la que salió. Sin
 * la lista de productos no se puede saber: vale que sí.
 * @param {any[]} lineas @param {string[]|null|undefined} productos
 */
function tieneAlgoDe(lineas, productos) {
  if (!productos) return true;
  const suyos = new Set(productos.map(normSku));
  return lineas.some((l) => Number(l.qty) > 0 && suyos.has(skuDe(l)));
}

/** @param {any} docData */
const productosDe = ({ lines }) =>
  JSON.stringify(
    dedupeLinesByCode(lines)
      .lines.map((/** @type {any} */ l) => [skuDe(l), Number(l.qty) || 0])
      .sort()
  );

/** Lo demás que se guarda con el pedido. @param {any} docData */
const datosDe = ({ lines, formaEntrega, condicionPago, observaciones, month }) =>
  JSON.stringify([
    formaEntrega || null,
    condicionPago || '',
    observaciones || '',
    month || '',
    [
      ...new Set(
        lines.map((/** @type {any} */ l) =>
          JSON.stringify([skuDe(l), l.precio ?? null, l.targetMonth || ''])
        )
      ),
    ].sort(),
  ]);

/** @param {any} r @returns {any} la respuesta, siempre con `ok` */
function normalizar(r) {
  if (typeof r?.ok !== 'boolean') return { ok: false, errorCode: 'SIN_RESPUESTA' };
  // Ya se guardó y además pasó a SAP: el servidor no lo deja editar.
  if (r.errorCode === 'PERMISSION_DENIED' && r.data?.pedidoId) {
    return { ok: true, pedidoId: r.data.pedidoId, idempotentHit: true };
  }
  return r;
}

/** @param {Deps} deps */
export function crearConfirmacion(deps) {
  /** @type {Map<string, Envio>} por cliente: lo que no se sabe guardado */
  const envios = new Map();
  /** @type {Map<string, { orden: unknown, productos: string[]|null|undefined }>} borradores cuya orden ya se procesó */
  const procesadas = new Map();
  let ocupado = false;
  /** @type {Envio|null} el que se está enviando */
  let enCurso = null;
  /** @type {{ clave: unknown }|null} */
  let turno = null;

  /**
   * El mismo pedido sigue siendo el mismo envío; también uno cambiado, si un
   * intento anterior pudo haberse guardado. La orden en espera y el número son
   * del borrador: si se reemplazó, van los del nuevo.
   * @param {string} clave @param {any} docData @param {boolean} generar
   * @param {string} productos @param {string} datos
   */
  function tomarEnvio(clave, docData, generar, productos, datos) {
    const huella = productos + datos;
    const orden = docData.waitlistOrigenId || null;
    let envio = envios.get(clave);
    const otraOrden = !!envio && orden !== null && orden !== envio.waitlistOrigenId;
    if (!envio || otraOrden || !(envio.dudoso || envio.huella === huella)) {
      const tipo = generar ? 'manual-backorder' : 'confirmacion';
      envio = {
        draftId: `${tipo}|${docData.orderNumber}|${deps.nuevoId()}`,
        orderNumber: docData.orderNumber,
        waitlistOrigenId: orden,
        source: docData.source,
        deLaOrden: docData._productosOrden,
        huella,
        dudoso: false,
        sinBuscar: false,
        suelto: false,
        numeros: new Set(),
        productos: new Set(),
        datos: new Set(),
      };
      envios.set(clave, envio);
    } else if (envio.suelto || !tieneAlgoDe(docData.lines, envio.deLaOrden)) {
      envio.suelto = false;
      envio.orderNumber = docData.orderNumber;
      envio.waitlistOrigenId = orden;
      envio.source = docData.source;
      envio.deLaOrden = docData._productosOrden;
    }
    envio.huella = huella;
    envio.productos.add(productos);
    envio.datos.add(datos);
    docData._draftId = envio.draftId;
    docData.orderNumber = envio.orderNumber;
    docData.waitlistOrigenId = envio.waitlistOrigenId;
    docData.source = envio.source;
    return envio;
  }

  /** @param {any} r @param {Envio} envio @returns {Resultado} */
  function rechazar(r, envio) {
    const codigo = String(r.errorCode);
    const texto = MENSAJES_VENDEDOR[codigo]?.texto;
    if (codigo === 'VERSION_OLD_CLIENT') return { estado: 'version' };
    if (codigo === 'VERSION_OLD') {
      if (deps.confirmar(texto)) deps.recargar();
    } else if (envio.suelto) {
      deps.mostrarError(T.FIJOS.envioDejado);
    } else if (SIN_RESPUESTA.has(codigo)) {
      deps.mostrarError(T.FIJOS.confirmarSinRespuesta);
    } else {
      const propio = codigo === 'INTERNO_CLIENTE_FUERA_DE_PAREJA' && r.message;
      deps.mostrarError(propio || texto || T.FIJOS.noSeGuardo);
    }
    return { estado: 'no', ...(codigo === 'WAITLIST_YA_CERRADA' && { ordenCerrada: true }) };
  }

  /** @param {any} r @param {Envio} envio @param {boolean} generar @returns {Resultado} */
  function terminar(r, envio, generar) {
    const sinPedido = r.sinPedido === true;
    const yaEstaba = r.idempotentHit === true;
    // La recuperación tras un corte puede ser de este mismo intento.
    const deAntes =
      (yaEstaba && !r._postHocRecovery) || (envio.sinBuscar && (yaEstaba || sinPedido));
    // Con varios números no se sabe cuál se guardó.
    const [numero = envio.orderNumber, otro] = envio.numeros;
    const orden = !deAntes ? envio.orderNumber : otro ? null : numero;
    const cambios = deAntes && envio.productos.size > 1;
    if (cambios) {
      deps.mostrarError(sinPedido ? T.FIJOS.ajusteConCambios : T.confirmadoConCambios(orden));
    } else {
      if (deAntes && !sinPedido && envio.datos.size > 1) {
        deps.mostrarError(T.FIJOS.datosAnteriores);
      }
      let aviso = generar
        ? T.backorderGuardado(orden)
        : T.pedidoConfirmado(orden, !!r.diffVsClient);
      if (sinPedido) aviso = T.cargaGuardada({ sinOrden: true, unified: false });
      else if (deAntes) aviso = T.yaGuardada(orden);
      deps.avisar(aviso, AVISO_MS);
    }
    return {
      estado: cambios ? 'cambios' : 'guardado',
      pedidoId: r.pedidoId || null,
      sinPedido,
      orderNumber: orden,
      lines: r.lines || [],
      absorptions: r.absorptions || [],
      boAbsorbedTotal: r.boAbsorbedTotal || 0,
    };
  }

  /** @param {any} docData @returns {Promise<Resultado>} */
  async function conversar(docData) {
    const generar = docData.origen === 'manual_backorder';
    const clave = `${generar ? 'generar' : 'pedido'}|${docData.key}`;
    const productos = productosDe(docData);
    const datos = datosDe(docData);
    const armadas = docData.linesPrebuilt;
    const envio = tomarEnvio(clave, docData, generar, productos, datos);
    enCurso = envio;
    /** @type {Datos|undefined} */
    let vistos;

    /** @param {Record<string, any>} extra */
    const enviar = async ({ decisiones, otros, aceptarStock }) => {
      docData._boCarga = { version: 1, decisiones: decisiones || [], otros: otros || [] };
      if (aceptarStock) docData._autoAcceptStockChange = true;
      if (generar && decisiones && vistos) {
        docData.linesPrebuilt = recortarArmadas(armadas, decisiones, vistos);
      }
      let r;
      deps.esperar(T.FIJOS.confirmando);
      try {
        r = normalizar(await deps.enviar(docData));
      } catch (e) {
        deps.registrarFallo(e);
        r = normalizar(null);
      } finally {
        deps.esperar(null);
      }
      if (SIN_RESPUESTA.has(r.errorCode)) {
        envio.dudoso = true;
        envio.sinBuscar = true;
        envio.numeros.add(envio.orderNumber);
      } else if (YA_BUSCO.has(r.errorCode)) envio.sinBuscar = false;
      return r;
    };

    const r = await decidirYReenviar(
      enviar,
      {
        avisar: deps.avisar,
        abrirPantalla: async (data, previas) => {
          // Ya no está el pedido sobre el que se preguntaría.
          if (envio.suelto) return null;
          vistos = data;
          return deps.abrirPantalla(data, { previas, sinEntrega: generar });
        },
      },
      {
        STOCK_CHANGED: async () =>
          !envio.suelto && deps.confirmar(MENSAJES_VENDEDOR.STOCK_CHANGED.texto)
            ? { aceptarStock: true }
            : null,
      }
    );
    if (r?.ok || (envio.suelto && !envio.dudoso)) envios.delete(clave);
    /** @type {Resultado} */
    let resultado = { estado: 'no' };
    if (r) resultado = r.ok ? terminar(r, envio, generar) : rechazar(r, envio);
    return envio.suelto ? { ...resultado, suelto: true } : resultado;
  }

  /**
   * Si al borrador le quedan productos de una orden ya procesada, cuál.
   * @param {string} key @param {any[]} lineas
   */
  function procesadaCon(key, lineas) {
    const p = procesadas.get(key);
    return p && tieneAlgoDe(lineas, p.productos) ? p : null;
  }

  /** Error propio, no del servidor. @param {unknown} e */
  function avisarFallo(e) {
    deps.registrarFallo(e);
    deps.mostrarError(enCurso?.suelto ? T.FIJOS.envioDejado : T.FIJOS.noSeGuardo);
  }

  return {
    activa: () => deps.activa(),
    avisarFallo,
    /** Al cambiar de usuario. */
    olvidar() {
      envios.clear();
      procesadas.clear();
    },
    /**
     * El borrador se borró, pasó a espera o se reemplazó. Si un intento pudo
     * guardarse, o se está enviando, se recuerda el envío, sin la orden: el
     * próximo pedido del cliente lo descubre en vez de cargarse dos veces.
     * @param {string} key
     */
    soltar(key) {
      const envio = envios.get(`pedido|${key}`);
      if (envio && (envio.dudoso || envio === enCurso)) envio.suelto = true;
      else envios.delete(`pedido|${key}`);
      procesadas.delete(key);
    },
    /** Si esa orden en espera se está confirmando, avisa. @param {unknown} orden su id */
    avisarSiSeEnvia(orden) {
      if (!orden || enCurso?.waitlistOrigenId !== orden) return false;
      deps.avisar(T.FIJOS.otraEnCurso, AVISO_MS);
      return true;
    },
    /** @param {any[]} a @param {any[]} b */
    mismosProductos: (a, b) => productosDe({ lines: a }) === productosDe({ lines: b }),
    /** El borrador cambió mientras se guardaba: lo nuevo no entró. @param {Resultado & { sinPedido?: boolean, orderNumber?: unknown }} r */
    avisarCambiosAfuera: (r) =>
      deps.mostrarError(
        r.sinPedido ? T.FIJOS.ajusteConCambios : T.confirmadoConCambios(r.orderNumber)
      ),
    /**
     * Ese borrador ya no lleva su orden, pero sus productos quizás ya se cargaron.
     * @param {string} key @param {any} docData
     */
    recordarProcesada(key, { orderNumber, _productosOrden }) {
      procesadas.set(key, { orden: orderNumber, productos: _productosOrden });
    },
    /** Antes de cargarlos como un pedido nuevo. @param {string} key @param {any[]} lineas */
    puedeConfirmarse(key, lineas) {
      const p = procesadaCon(key, lineas);
      return !p || deps.confirmar(T.ordenYaProcesada(p.orden));
    },
    /**
     * Antes de pasar a espera un borrador que se está confirmando, que pudo
     * haberse guardado como pedido, o cuya orden ya se procesó.
     * @param {string} key @param {any[]} lineas
     */
    puedeIrAEspera(key, lineas) {
      const envio = envios.get(`pedido|${key}`);
      const enviando = turno?.clave === key || (!!envio && envio === enCurso);
      if (enviando && !envio?.suelto) {
        deps.avisar(T.FIJOS.otraEnCurso, AVISO_MS);
        return false;
      }
      if (envio?.sinBuscar && !envio.suelto) return deps.confirmar(T.FIJOS.esperaDudosa);
      const p = procesadaCon(key, lineas);
      return !p || deps.confirmar(T.ordenYaProcesadaEspera(p.orden));
    },
    tieneAlgoDe,
    /**
     * Con un intento sin respuesta no se sabe cómo quedó la orden: no se afirma nada.
     * @param {string} key @param {unknown} orden
     */
    avisarOrdenSuelta(key, orden) {
      if (!envios.get(`pedido|${key}`)?.sinBuscar) deps.mostrarError(T.ordenSigueEnEspera(orden));
    },
    avisarCambioDePedido: () => deps.avisar(T.FIJOS.cambioDePedido, AVISO_MS),
    /**
     * Cubre también lo previo al envío (preguntar, reservar el número). Corre
     * `fn` en el acto: quien llama depende de eso.
     * @template R
     * @param {unknown} clave @param {() => Promise<R>} fn
     * @returns {Promise<R|undefined>}
     */
    async deAUno(clave, fn) {
      if (turno) {
        // Doble toque sobre el mismo pedido: sigue el primero, sin decir nada.
        if (turno.clave !== clave) deps.avisar(T.FIJOS.otraEnCurso, AVISO_MS);
        return undefined;
      }
      turno = { clave };
      try {
        return await fn();
      } finally {
        turno = null;
      }
    },
    /**
     * Confirma y conversa con el usuario hasta terminar. Ya muestra todos los
     * avisos; en `docData` quedan el envío y el número de orden usados.
     * @param {any} docData
     * @returns {Promise<Resultado>}
     */
    async confirmar(docData) {
      if (ocupado) {
        deps.avisar(T.FIJOS.otraEnCurso, AVISO_MS);
        return { estado: 'ocupado' };
      }
      ocupado = true;
      try {
        return await conversar(docData);
      } catch (e) {
        avisarFallo(e);
        return { estado: 'no' };
      } finally {
        ocupado = false;
        enCurso = null;
      }
    },
  };
}
