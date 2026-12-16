// @ts-check
/**
 * Textos de la pantalla "validar backorder al cargar". Todo lo que se lee en
 * ella sale de acá: cambiar una frase no toca lógica.
 *
 * Puro: devuelve strings, sin efectos.
 */
import { formatFechaCorta } from './l_bo_entry_texts.js';

/**
 * @typedef {{
 *   x: number, e: number, q: number, alGuardar: number, desestimadas: number, entregaAnulada: number,
 *   deEspera: number, dePedidos: { fecha: string|null, unidades: number }[]
 * }} Detalle
 */

/** @param {number} n @param {string} uno @param {string} varios */
const plural = (n, uno, varios) => (n === 1 ? uno : varios);

export const FIJOS = {
  repetidos: 'Productos repetidos',
  desestimarTodas: 'Desestimar todas las nuevas',
  cambiaron:
    'Los números cambiaron mientras decidías. Revisá lo que quedó sin decidir antes de guardar.',
  decidido: 'Decidido',
  faltaDecidir: 'Falta decidir',
  paraCorregir: 'Para corregir',
  yaTiene: 'Ya tiene',
  pideAhora: 'Pide ahora',
  quedaria: 'Quedaría',
  entregar: 'Entregar ahora',
  dejar: 'Dejar en backorder',
  posibleDuplicado:
    'Pide la misma cantidad que ya tenía. Puede ser el mismo pedido cargado dos veces.',
  filaCambio: 'Cambió mientras decidías. Mirá los números y volvé a decidir.',
  soloLectura: 'No podés cambiarlo.',
  yaSoloLectura: 'Ya no podés cambiarlo: queda como estaba.',
  sacar: 'Sacar',
  volverCantidad: 'Volver',
  resto: 'Los productos del pedido que no están en backorder entran sin cambios.',
  total: 'Backorder total del cliente',
  volver: 'Volver al pedido',
  guardar: 'Guardar',
  revisarNumeros: 'Los números cambiaron mientras decidías. Revisalos y volvé a guardar.',
  sinRespuesta:
    'No pudimos confirmar si el pedido se guardó. Tu carga sigue acá: revisá la conexión y volvé a guardarla ahora. Si ya pasó un rato, fijate antes si está en la lista de espera.',
  pedidoSinBorrar:
    'La lista de espera ya se actualizó, pero no se pudo borrar el pedido de Pendientes. Volvé a moverlo ahora para terminar, o borralo desde ahí. Si recargaste la página, no lo muevas: borralo.',
  movidaSinOrdenConCambios:
    'Este pedido ya se había movido con los productos anteriores: el backorder se actualizó y no quedó nada para cargar. Lo que cambiaste después no entró y el pedido sigue en Pendientes: cargá los cambios en un pedido nuevo y después borralo desde ahí.',
  sinAcceso:
    'No se guardó: tu sesión venció o no tenés permiso. Volvé a entrar o pedile ayuda a un administrador. Tu carga sigue acá.',
  otraEnCurso: 'Todavía se está guardando otro pedido. Esperá unos segundos.',
  entregaAnterior:
    'Este pedido ya se había guardado antes. Quedaron la forma de entrega y las observaciones anteriores: los cambios que hiciste ahora corregilos en la orden.',
  confirmando: 'Confirmando el pedido, esperá unos segundos…',
  confirmarSinRespuesta:
    'No pudimos saber si el pedido se guardó. Tu carga sigue acá: revisá la conexión y volvé a confirmarla ahora. Si recargaste la página, fijate antes si ya está en Pedidos.',
  datosAnteriores:
    'Este pedido ya se había guardado antes, con los datos de ese momento. Si después cambiaste precios, pago, entrega, mes u observaciones, corregilos en el pedido.',
  ajusteConCambios:
    'Esta carga ya se había guardado con los productos anteriores: el backorder se actualizó y no quedó nada para cargar. Lo que cambiaste después no entró y sigue acá: dejá solo lo que falta y volvé a confirmar.',
  esperaDudosa:
    'El último intento de confirmar este pedido quedó sin respuesta y puede haberse guardado. Fijate antes en Pedidos: si ya está y lo pasás a la lista de espera, queda cargado dos veces.\n\n¿Pasarlo igual?',
  envioDejado:
    'No pudimos terminar de confirmar el pedido que dejaste. Fijate en Pedidos antes de volver a cargarlo.',
  cambioDePedido: 'Cambiaste de pedido antes de terminar. El anterior no se confirmó.',
  noSeGuardo: 'No se pudo guardar el pedido. Tu carga sigue acá: volvé a intentar en un momento.',
};

/** @param {number} n */
export const fusionadas = (n) => `Se fusionaron ${n} línea(s) con el mismo SKU`;

/**
 * "Volver a espera" repetido, con productos distintos a los que se guardaron.
 * @param {unknown} orden
 */
export const movidaConCambios = (orden) =>
  `Este pedido ya se había movido a la ${orden ? `ORDEN ${orden}` : 'lista de espera'} con los productos anteriores. Lo que cambiaste después no entró y el pedido sigue en Pendientes: pasá los cambios a la orden y después borralo desde ahí.`;

/** @param {unknown} orden */
const entreParentesis = (orden) => (orden ? ` (ORDEN ${orden})` : '');

/**
 * Repetir una confirmación sin respuesta, con productos distintos.
 * @param {unknown} orden
 */
export const confirmadoConCambios = (orden) =>
  `Este pedido ya se había guardado${entreParentesis(orden)} con los productos anteriores. Lo que cambiaste después no entró y sigue acá: mirá el pedido guardado, dejá solo lo que falta y volvé a confirmar.`;

/** @param {unknown} orden */
export const ordenSigueEnEspera = (orden) =>
  `Este pedido ya no tiene ningún producto de la ${orden ? `ORDEN ${orden}` : 'orden en espera'}. Esa orden queda en la lista de espera tal como estaba.`;

/** @param {unknown} orden */
export const ordenYaProcesada = (orden) =>
  `Estos productos eran de la ${orden ? `ORDEN ${orden}` : 'orden en espera'}, que ya se procesó. Si ya están en Pedidos, quedan cargados dos veces.\n\n¿Confirmarlos igual como un pedido nuevo?`;

/** Lo mismo, al mandarlo a la lista de espera. @param {unknown} orden */
export const ordenYaProcesadaEspera = (orden) =>
  `Estos productos eran de la ${orden ? `ORDEN ${orden}` : 'orden en espera'}, que ya se procesó. Si ya están en Pedidos y los pasás a la lista de espera, quedan cargados dos veces.\n\n¿Pasarlos igual?`;

/** Sin cantidades: puede guardarse menos de lo cargado. @param {unknown} orden @param {boolean} faltoStock */
export const pedidoConfirmado = (orden, faltoStock) =>
  `Pedido confirmado${entreParentesis(orden)}${faltoStock ? '. Una parte no tenía stock y quedó en backorder' : ''}`;

/** @param {unknown} orden */
export const backorderGuardado = (orden) => `Backorder guardado${entreParentesis(orden)}`;

/** @param {unknown} orden */
export const yaGuardada = (orden) =>
  `Este pedido ya se había guardado la primera vez${orden ? ` (ORDEN ${orden})` : ''}`;

/**
 * Aviso al terminar. Sin cantidades: la orden puede llevar menos de lo cargado.
 * @param {{ sinOrden: boolean, unified: boolean, orderNumber?: unknown, targetOrderNumber?: unknown }} r
 */
export function cargaGuardada({ sinOrden, unified, orderNumber, targetOrderNumber }) {
  if (sinOrden) return 'No quedó nada nuevo para cargar. El backorder se actualizó';
  if (!unified)
    return `Pedido guardado en lista de espera${orderNumber ? ` (ORDEN ${orderNumber})` : ''}`;
  return targetOrderNumber
    ? `Se actualizó la ORDEN ${targetOrderNumber} en lista de espera`
    : 'Se actualizó la orden que ya estaba en lista de espera';
}

/** @param {string} cliente */
export const titulo = (cliente) =>
  `${String(cliente || '').trim() || 'El cliente'} ya tiene productos en backorder`;

/** @param {number} n */
export function bajada(n) {
  if (n === 0) return 'El pedido nuevo no repite productos. Podés guardar.';
  return `El pedido nuevo repite ${n} ${plural(n, 'producto', 'productos')}. Decidí cuántas unidades quedan.`;
}

/** @param {{ e: number, q: number }} a */
const efecto = ({ e, q }) =>
  `(${e ? `${plural(e, 'se entrega', 'se entregan')} ${e}, ` : ''}${plural(q, 'queda', 'quedan')} ${q})`;

/** @param {{ e: number, q: number }} a */
export const botonDesestimar = (a) => `Desestimar nuevas ${efecto(a)}`;

/** @param {{ e: number, q: number }} a */
export const botonSumar = (a) => `Sumar ${efecto(a)}`;

/** @param {{ prevista: number, tope: number, libre: number }|null} a */
export function entregaRecortada(a) {
  if (!a) return '';
  const motivo =
    a.libre > a.tope
      ? `ahora el máximo es ${a.tope}`
      : a.libre > 0
        ? `solo hay ${a.libre} en stock`
        : 'ya no hay stock';
  return `La orden en espera tenía ${a.prevista} para entregar, pero ${motivo}.`;
}

/** @param {number} libre */
export const hayStock = (libre) => `Hay ${libre} en stock. Podés entregar una parte ahora.`;

/** @param {number} p @param {number} w */
export const desglose = (p, w) => `Ya tiene ${p} en pedidos y ${w} en la orden en espera.`;

/** @param {number} n */
export const asignadas = (n) =>
  `Además tiene ${n} ya ${plural(n, 'asignada', 'asignadas')}. No ${plural(n, 'se toca', 'se tocan')}.`;

/** @param {number} x */
export const sinPermiso = (x) =>
  `Podés sumar o desestimar lo nuevo, pero no bajar ${plural(x, 'la que ya tenía', `las ${x} que ya tenía`)}.`;

/** @param {number} n */
export const otrosTitulo = (n) =>
  plural(n, 'Otro producto en backorder', `Otros ${n} productos en backorder`);

/** @param {boolean} editable @param {number} errores */
export function otrosAyuda(editable, errores) {
  if (errores > 0) return `· ${errores} para corregir`;
  return editable ? '· tocá para revisar o bajar' : '· tocá para ver';
}

/** @param {number} x @param {string|null} fecha la más vieja; null: solo espera en la orden */
export function otroTiene(x, fecha) {
  return fecha
    ? `Tiene ${x} desde el ${formatFechaCorta(fecha)}`
    : `Tiene ${x} ${plural(x, 'pendiente', 'pendientes')}`;
}

/** @param {number} antes @param {number} despues */
export const totales = (antes, despues) =>
  `${antes} → ${despues} ${plural(despues, 'unidad', 'unidades')}`;

/** @param {number} faltan */
export const botonGuardar = (faltan) =>
  faltan > 0 ? `${plural(faltan, 'Falta', 'Faltan')} ${faltan} por decidir` : FIJOS.guardar;

/**
 * @param {'NUMERO'|'MAXIMO'|'STOCK'|'SIN_PERMISO'} motivo
 * @param {'e'|'q'} campo
 * @param {{ x: number, y: number, e: number, libre: number }} d
 */
export function error(motivo, campo, { x, y, e, libre }) {
  if (motivo === 'NUMERO') return 'Escribí un número entero, sin signos ni decimales.';
  if (campo === 'e') return `Como máximo podés entregar ${Math.min(libre, x + y)}.`;
  if (motivo === 'SIN_PERMISO') return `No podés bajar lo que ya tenía. El mínimo es ${x - e}.`;
  return `El máximo es ${x + y - e}.`;
}

/** @param {string[]} partes */
const enumerar = (partes) =>
  partes.length < 2
    ? partes.join('')
    : `${partes.slice(0, -1).join(', ')} y ${partes[partes.length - 1]}`;

/**
 * Explica qué pasa con las unidades de un producto ya decidido.
 * @param {Detalle|null} d
 */
export function resultado(d) {
  if (!d) return '';
  const frases = [];
  const sacan = d.dePedidos.map(({ fecha, unidades }) =>
    fecha
      ? `${unidades} del pedido del ${formatFechaCorta(fecha)}`
      : `${unidades} de un pedido sin fecha`
  );
  if (d.deEspera) sacan.unshift(`${d.deEspera} de la orden en espera`);
  if (d.e && d.alGuardar < d.x) {
    // Dos momentos: lo que se saca baja al guardar; lo entregado, al confirmar.
    frases.push(
      `Al guardar, el backorder pasa de ${d.x} a ${d.alGuardar}: se sacan ${enumerar(sacan)}.`,
      `Al confirmarse la entrega de ${d.e}, queda en ${d.q}.`
    );
  } else {
    const cuando = d.e ? ' cuando se confirme la entrega' : '';
    if (d.e) frases.push(`${plural(d.e, 'Se entrega', 'Se entregan')} ${d.e} ahora.`);
    frases.push(
      d.q === d.x
        ? `El backorder queda en ${d.q}.`
        : `El backorder pasa de ${d.x} a ${d.q}${cuando}.`
    );
    if (sacan.length) frases.push(`Se sacan ${enumerar(sacan)}.`);
  }
  if (d.desestimadas) {
    const n = d.desestimadas;
    frases.push(
      `${plural(n, 'Se desestima', 'Se desestiman')} ${n} ${plural(n, 'nueva', 'nuevas')}.`
    );
  }
  if (d.entregaAnulada) {
    const n = d.entregaAnulada;
    frases.push(
      plural(n, 'Ya no se entrega la prevista.', `Ya no se entregan las ${n} previstas.`)
    );
  }
  return frases.join(' ');
}
