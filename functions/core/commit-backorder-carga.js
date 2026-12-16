// @ts-check
/**
 * Decisión de backorder dentro de la confirmación (commit-pedido-core.js).
 *
 * Acá W es siempre 0: lo que espera en la orden de origen es justo lo que se
 * confirma (Y), no algo que el cliente ya tenía.
 *
 * Uso: `prepararCarga` una vez, antes de la transacción; `decidirBackorder` en
 * cada intento. Un SKU sin decisión ni marca sigue el camino de siempre.
 */
import { healAsigRefs } from './asig-ref-healing.js';
import {
  abiertas,
  calcularFilas,
  marcaVigente,
  normSku,
  repartirEntrega,
  skuDe,
  sueltasDe,
} from './backorder-carga.js';
import {
  aplicarBajas,
  armarRegistro,
  camposAuditoria,
  datosDeRechazo,
  esClienteAjeno,
  leerLibre,
  leerModo,
  leerPedidosCliente,
  puedeBajar,
  textoDeCambio,
  validarDecisiones,
} from './backorder-carga-io.js';
import { makeGetRoleDoc } from './interno-scope.js';

/**
 * Renglón del pedido tal como llegó. Se toma antes de la transacción porque la
 * corrección de refs modifica el payload y un reintento vería otra cosa.
 * @typedef {{ linea: any, sku: string, desc: string, qty: number, asigRefs: any, sueltas: number,
 *   asignadas: number }} Renglon
 * @typedef {{ cardCode: string, modo: 'apagado'|'pantalla'|'exigir', sabePreguntar: boolean,
 *   decisiones: any[], otros: any[], renglones: Renglon[] }} Carga
 *
 * Lo que se confirma de un renglón de un SKU decidido: `aEntregar` es el tope.
 * @typedef {{ sku: string, asigRefs: any, asignadas: number, aEntregar: number, ultimo: boolean }} Plan
 * @typedef {{ e: number, n: number, d: number }} Decidida `d`: sueltas confirmadas hasta ahora.
 * @typedef {{ decididas: Map<string, Decidida>, planes: Map<any, Plan>, tocados: Set<string>,
 *   pedidos: any[], bajas: { original: any, lines: any[], historial: any[] }[],
 *   frescas: Set<string>, sinLineasNuevas: boolean, cambios: any[], sinDecision: string[] }} Decision
 * `frescas`: SKUs decididos en este envío, no por una marca guardada.
 * @typedef {{ error: { code: string, message: string, data: any } }} Rechazo
 */

const MENSAJES = {
  BO_DECISION_REQUIRED:
    'El cliente ya tiene en backorder productos de este pedido. Actualizá la app para elegir cuánto queda.',
  BO_DECISION_STALE:
    'El backorder o el stock cambió mientras decidías. Revisá los números y volvé a guardar.',
  BO_DECISION_INVALID: 'Hay cantidades de backorder que no se pueden guardar. Revisalas.',
};

/** @param {any} v @returns {any[]} */
const lista = (v) => (Array.isArray(v) ? v : []);
/** @param {any} v */
const num = (v) => Number(v) || 0;

/**
 * @param {any} deps
 * @param {any} payload
 * @returns {Promise<Carga>}
 */
export async function prepararCarga(deps, payload) {
  const cardCode = String(payload.cardCode || '').trim();
  const sabePreguntar = payload.boCarga?.version === 1;
  return {
    cardCode,
    modo: await leerModo(deps.fbDb),
    sabePreguntar,
    decisiones: sabePreguntar ? lista(payload.boCarga.decisiones) : [],
    otros: sabePreguntar ? lista(payload.boCarga.otros) : [],
    renglones: payload.lines.map((/** @type {any} */ linea) => {
      const qty = num(linea.cantidad);
      const sueltas = sueltasDe({ qty, asigRefs: linea.asigRefs });
      return {
        linea,
        sku: normSku(linea.sku),
        desc: String(linea.desc || ''),
        qty,
        asigRefs: linea.asigRefs,
        sueltas,
        asignadas: qty - sueltas,
      };
    }),
  };
}

/**
 * ¿Este borrador ya terminó sin pedido? Si no se puede leer, sigue el camino
 * normal: la transacción lo vuelve a mirar.
 * @param {any} fbDb
 * @param {string} draftId
 * @returns {Promise<boolean>}
 */
export async function envioSinPedido(fbDb, draftId) {
  try {
    const snap = await fbDb.collection('pedido_draft_locks').doc(draftId).get();
    return snap.exists && snap.data()?.sinPedido === true;
  } catch {
    return false;
  }
}

/**
 * Marca de que una orden en espera ya se procesó. Vive con los cierres de envío
 * porque el documento de la orden se borra.
 * @param {any} fbDb
 * @param {string} waitlistId
 */
export const marcaOrdenRef = (fbDb, waitlistId) =>
  fbDb.collection('pedido_draft_locks').doc(`orden_${waitlistId}`);

/** @param {Carga} carga */
const pregunta = ({ modo, sabePreguntar }) =>
  modo === 'exigir' || (modo === 'pantalla' && sabePreguntar);
/** @param {Carga} carga */
const decidio = ({ decisiones, otros }) => decisiones.length > 0 || otros.length > 0;

/**
 * ¿La respuesta puede traer el backorder del cliente?
 * @param {Carga} carga
 */
export const puedeMostrarFilas = (carga) => pregunta(carga) || decidio(carga);

/**
 * Para elegir qué stock consultar en vivo: lo asignado más lo elegido, si supera
 * a lo pedido. Una marca nunca lo supera: su cantidad es max(e, n). Modifica
 * `porSku`.
 * @param {Carga} carga
 * @param {Record<string, number>} porSku
 */
export function sumarEntregaElegida({ decisiones, renglones }, porSku) {
  const elegidas = new Map(decisiones.map((d) => [normSku(d?.sku), d?.e]));
  for (const k of Object.keys(porSku)) {
    const e = elegidas.get(normSku(k));
    if (!Number.isInteger(e)) continue;
    const propios = renglones.filter((r) => r.sku === normSku(k));
    const asignadas = propios.reduce((s, r) => s + r.asignadas, 0);
    porSku[k] = Math.max(porSku[k], asignadas + e);
  }
}

/**
 * Correcciones de refs de todos los intentos, una por renglón y ref. Los
 * renglones decididos parten siempre de las refs recibidas: de ellos valen solo
 * las del último intento.
 * @param {any[]|undefined} previas
 * @param {any[]} nuevas
 * @param {(renglon: number) => boolean} decidido
 * @returns {any[]}
 */
export function unirCorrecciones(previas, nuevas, decidido) {
  /** @param {any} ev */
  const clave = (ev) => `${ev.payloadLineIdx}|${ev.pedidoOrigenId}|${ev.lineIndex}`;
  const claves = new Set(nuevas.map(clave));
  return [
    ...lista(previas).filter((ev) => !decidido(ev.payloadLineIdx) && !claves.has(clave(ev))),
    ...nuevas,
  ];
}

/**
 * Lo ya decidido al guardar en espera. Vale si la cantidad suelta del pedido es
 * la que se decidió.
 * @param {any} orden orden de origen leída en la transacción
 * @param {Map<string, number>} sueltas
 * @returns {Map<string, { e: number, n: number }>}
 */
function leerMarcas(orden, sueltas) {
  /** @type {Map<string, { e: number, n: number, qty: number, vale: boolean }>} */
  const porSku = new Map();
  for (const item of lista(orden?.items)) {
    if (sueltasDe(item) <= 0) continue;
    const m = marcaVigente(item);
    const sana =
      !!m && [m.e, m.n].every((v) => Number.isInteger(v) && v >= 0) && Math.max(m.e, m.n) === m.qty;
    const previa = porSku.get(skuDe(item)) || { e: 0, n: 0, qty: 0, vale: true };
    porSku.set(skuDe(item), {
      e: previa.e + num(m?.e),
      n: previa.n + num(m?.n),
      qty: previa.qty + num(m?.qty),
      vale: previa.vale && sana,
    });
  }
  return new Map([...porSku].filter(([sku, m]) => m.vale && sueltas.get(sku) === m.qty));
}

/**
 * Reparte `e` entre los renglones del SKU en orden; si se entrega más de lo que
 * pide ahora, el resto va en el último renglón con sueltas.
 * @param {Renglon[]} renglones
 * @param {string} sku
 * @param {number} e
 * @returns {[any, Plan][]}
 */
function planear(renglones, sku, e) {
  const propios = renglones.filter((r) => r.sku === sku);
  const ultimo = propios.filter((r) => r.sueltas > 0).pop();
  let resto = e;
  return propios.map((r) => {
    const entrega = r === ultimo ? resto : Math.min(r.sueltas, resto);
    resto -= entrega;
    const { asigRefs, asignadas } = r;
    const plan = { sku, asigRefs, asignadas, aEntregar: asignadas + entrega, ultimo: r === ultimo };
    return [r.linea, plan];
  });
}

/**
 * ¿Las líneas armadas de Generar Backorder suman `n`? Se miran las que se
 * guardan, tanto la cantidad como lo pendiente.
 * @param {any} payload
 * @param {string} sku
 * @param {number} n
 */
function armadasSuman(payload, sku, n) {
  const propias = lista(payload.linesPrebuilt).filter(
    (l) =>
      skuDe(l) === sku &&
      num(l.qty) > 0 &&
      ['ASIG', 'BO'].includes(String(l.state || '').toUpperCase())
  );
  return (
    propias.reduce((s, l) => s + num(l.qty), 0) === n &&
    propias.reduce((s, l) => s + (num(l.qtyOpen) || num(l.qty)), 0) === n
  );
}

/**
 * Lee el backorder del cliente y resuelve qué se entrega, qué queda y qué se
 * baja. Solo lecturas.
 * @param {any} tx
 * @param {{ deps: any, payload: any, carga: Carga, orden: any, nowIso: string }} a
 * @returns {Promise<Decision|Rechazo|null>} null: no hay nada que decidir ni avisar.
 */
export async function decidirBackorder(tx, { deps, payload, carga, orden, nowIso }) {
  const { cardCode, modo, sabePreguntar, decisiones, otros, renglones } = carga;
  const pregunto = pregunta(carga);
  if (!cardCode) return null;
  const esGenerar = payload.origen === 'manual_backorder';

  /** @type {Map<string, number>} */
  const sueltas = new Map();
  for (const r of renglones) sueltas.set(r.sku, (sueltas.get(r.sku) || 0) + r.sueltas);
  const marcas = esGenerar ? new Map() : leerMarcas(orden, sueltas);
  if (modo === 'apagado' && !decidio(carga) && marcas.size === 0) return null;

  // ---- Lecturas ----
  const pedidos = await leerPedidosCliente(tx, deps.fbDb, cardCode);
  const nuevas = renglones.map(({ sku, desc, qty, asignadas }) => ({ sku, desc, qty, asignadas }));
  let filas = calcularFilas({ pedidos, espera: [], nuevas, libre: {} });
  const enviados = new Set(decisiones.map((d) => normSku(d?.sku)));
  /** @param {{ repetidos: any[] }} f */
  const sinMarcadas = (f) => f.repetidos.filter((r) => enviados.has(r.sku) || !marcas.has(r.sku));

  /** @type {{ repetidos: any[], otros: any[] }} */
  let resueltas = { repetidos: [], otros: [] };
  /** @type {Extract<ReturnType<typeof aplicarBajas>, { ok: true }>} */
  let bajas = { ok: true, porPedido: new Map(), quitado: {} };
  if (decidio(carga) || (pregunto && sinMarcadas(filas).length > 0)) {
    const lineas = pedidos.flatMap((p) => lista(p.lines));
    const skus = [...sueltas.keys(), ...lineas.map(skuDe)];
    const libre = await leerLibre(tx, deps.fbDb, skus);
    filas = calcularFilas({ pedidos, espera: [], nuevas, libre });
    const repetidos = sinMarcadas(filas);

    const auth = { uid: String(deps.callerUid || '').trim(), role: deps.callerRole };
    const getRoleDoc = deps.getRoleDoc || makeGetRoleDoc(deps.fbDb);
    /** @type {Record<string, boolean>} */
    const permisos = {};
    for (const f of [...repetidos, ...filas.otros]) {
      const ids = new Set(f.origenes.map((/** @type {any} */ o) => o.pedidoId));
      const conSku = pedidos.filter((p) => ids.has(p.id));
      permisos[f.sku] = await puedeBajar({ auth, pedidos: conSku, getRoleDoc });
    }
    /** @type {boolean|undefined} */
    let ajeno;
    const esAjeno = async () => {
      ajeno ??= await esClienteAjeno({ fbDb: deps.fbDb, auth, cardCode, docs: pedidos });
      return ajeno;
    };
    /** @param {keyof typeof MENSAJES} code @param {string[]} lasSkus @returns {Promise<Rechazo>} */
    const rechazar = async (code, lasSkus) => ({
      error: {
        code,
        message: MENSAJES[code],
        data: {
          ...datosDeRechazo({
            clientName: payload.clientName,
            repetidos,
            otros: filas.otros,
            permisos,
            skus: lasSkus,
            ajeno: await esAjeno(),
            modo,
          }),
          _logExtra: { skus: lasSkus },
        },
      },
    });
    // Acertar una cantidad de un cliente ajeno no puede responder distinto que errarla.
    // Apagado no muestra los repetidos: ahí tampoco se responde por ellos.
    const aCiegas = modo === 'apagado' ? [...decisiones, ...otros] : otros;
    if (aCiegas.length && (await esAjeno())) {
      return rechazar(
        'BO_DECISION_INVALID',
        aCiegas.map((o) => normSku(o?.sku))
      );
    }

    // Generar Backorder no entrega nada.
    const entregan = esGenerar ? decisiones.filter((d) => d?.e !== 0) : [];
    if (entregan.length) {
      return rechazar(
        'BO_DECISION_INVALID',
        entregan.map((d) => normSku(d?.sku))
      );
    }
    const r = validarDecisiones({
      filas: {
        repetidos: pregunto ? repetidos : repetidos.filter((f) => enviados.has(f.sku)),
        otros: filas.otros,
      },
      decisiones,
      otros,
      permisos,
    });
    if (!r.ok) return rechazar(r.errorCode, r.skus);
    resueltas = r.resueltas;

    const malArmadas = esGenerar
      ? resueltas.repetidos.filter((d) => !armadasSuman(payload, d.sku, d.n)).map((d) => d.sku)
      : [];
    if (malArmadas.length) return rechazar('BO_DECISION_STALE', malArmadas);

    const aplicadas = aplicarBajas({
      pedidos,
      bajas: [...resueltas.repetidos, ...resueltas.otros].map((d) => ({
        sku: d.sku,
        quitar: d.quitarDePedidos,
      })),
      meta: { at: nowIso, by: payload.ownerEmail || auth.uid, requestId: payload.draftId },
    });
    if (!aplicadas.ok) return rechazar('BO_DECISION_STALE', aplicadas.skus);
    bajas = aplicadas;
  }

  /** @type {Map<string, Decidida>} */
  const decididas = new Map();
  for (const [sku, { e, n }] of marcas) decididas.set(sku, { e, n, d: 0 });
  for (const { sku, e, n } of resueltas.repetidos) decididas.set(sku, { e, n, d: 0 });
  const { quitado, porPedido } = bajas;
  // Al decidir, lo devuelto ya se vio como backorder (X): no se entrega también como asignado.
  const frescas = new Set(resueltas.repetidos.map((d) => d.sku));
  let porEntregar = renglones;
  if (payload.origen === 'cpst' && frescas.size) {
    const abiertos = pedidos.map((p) => ({ ...p, _fsId: p.id }));
    const { devueltas, vigentes } = devueltasPorRenglon(renglones, abiertos);
    porEntregar = renglones.map((r, i) => {
      if (!frescas.has(r.sku)) return r;
      const repetidas = Math.min(devueltas[i], Math.max(0, r.asignadas - vigentes[i]));
      return { ...r, asignadas: r.asignadas - repetidas };
    });
  }
  const tocados = new Set([...decididas.keys(), ...resueltas.otros.map((o) => o.sku)]);
  // Las líneas viejas sin qtyOpen cuentan en X; la absorción las leería como 0.
  /** @param {any} l */
  const conAbiertas = (l) =>
    l?.state === 'BO' && l.qtyOpen == null && tocados.has(skuDe(l))
      ? { ...l, qtyOpen: abiertas(l) }
      : l;
  return {
    decididas,
    planes: new Map([...decididas].flatMap(([sku, { e }]) => planear(porEntregar, sku, e))),
    tocados,
    frescas,
    // Con las bajas ya hechas: la entrega descuenta de lo que quedó.
    pedidos: pedidos.map((p) => ({
      ...p,
      _fsId: p.id,
      lines: lista(porPedido.get(p.id)?.lines ?? p.lines).map(conAbiertas),
    })),
    bajas: pedidos.flatMap((original) => {
      const b = porPedido.get(original.id);
      return b ? [{ original, lines: b.lines, historial: b.historial }] : [];
    }),
    sinLineasNuevas:
      renglones.every((r) => decididas.has(r.sku)) &&
      [...decididas.values()].every((d) => d.n === 0),
    cambios: [...resueltas.repetidos, ...resueltas.otros.map((o) => ({ ...o, y: 0, e: 0 }))].map(
      (c) => ({ ...c, quitado: quitado[c.sku] })
    ),
    sinDecision: modo === 'pantalla' && !sabePreguntar ? sinMarcadas(filas).map((f) => f.sku) : [],
  };
}

/**
 * Anota lo confirmado de un renglón y devuelve su backorder nuevo: lo asignado
 * que faltó más, en el último renglón, lo nuevo que no se entregó.
 * @param {Decision} decision
 * @param {Plan} plan
 * @param {number} confirmadas
 * @returns {number}
 */
export function anotarEntrega(decision, plan, confirmadas) {
  const dec = /** @type {Decidida} */ (decision.decididas.get(plan.sku));
  const deAsignadas = Math.min(plan.asignadas, confirmadas);
  dec.d += confirmadas - deAsignadas;
  return plan.asignadas - deAsignadas + (plan.ultimo ? repartirEntrega(dec).boNuevo : 0);
}

/**
 * Unidades a descontar del backorder viejo en los SKUs decididos: lo entregado
 * que supera a lo nuevo, más lo confirmado cuya asignación ya no existe (volvió
 * a backorder). Modifica `porSku`; el resto de los SKUs queda como estaba.
 * @param {Decision} decision
 * @param {Record<string, number>} porSku
 * @param {Map<any, number>} confirmadaPorLinea
 * @param {(linea: any, sku: string) => number} asignadasVigentes
 */
export function ajustarDescuentos(decision, porSku, confirmadaPorLinea, asignadasVigentes) {
  for (const k of Object.keys(porSku)) if (decision.decididas.has(normSku(k))) delete porSku[k];
  for (const [sku, dec] of decision.decididas) porSku[sku] = repartirEntrega(dec).descontarViejo;
  for (const [linea, plan] of decision.planes) {
    const deAsignadas = Math.min(plan.asignadas, confirmadaPorLinea.get(linea) || 0);
    porSku[plan.sku] += Math.max(0, deAsignadas - asignadasVigentes(linea, plan.sku));
  }
}

/** Refs caídas cuyas unidades no volvieron a backorder. */
const NO_VOLVIERON = new Set(['rechazo_explicito', 'consumida_otro_pedido']);

/**
 * Unidades de cada renglón que dejaron de estar asignadas y hoy siguen abiertas
 * en el backorder del pedido de origen. Parte siempre de las refs recibidas, así
 * un reintento da lo mismo.
 * @param {Renglon[]} renglones
 * @param {any[]} pedidos abiertos del cliente, con `_fsId`
 * @returns {{ devueltas: number[], vigentes: number[] }} por posición del renglón; `vigentes`:
 *   lo que sigue asignado
 */
function devueltasPorRenglon(renglones, pedidos) {
  const origenes = new Map(
    pedidos.map((p) => [p._fsId, { exists: true, data: { lines: lista(p.lines) } }])
  );
  const copia = { lines: renglones.map((r) => ({ asigRefs: lista(r.asigRefs) })) };
  const devueltas = renglones.map(() => 0);
  /** @type {Map<any, number>} */
  const quedan = new Map();
  for (const ev of healAsigRefs(copia, /** @type {any} */ (origenes)).events) {
    if (NO_VOLVIERON.has(ev.reason)) continue;
    const i = ev.payloadLineIdx;
    let faltan = num(ev.originalQty ?? ev.qtyAsignada) - num(ev.clampedQty);
    const desde = [num(ev.lineIndex), ev.newLineIndex ?? num(ev.lineIndex)];
    const { lines } = /** @type {any} */ (origenes.get(ev.pedidoOrigenId)).data;
    lines.forEach((/** @type {any} */ l, /** @type {number} */ li) => {
      if (l?.state !== 'BO' || !l.asigRevertidaReason || skuDe(l) !== renglones[i].sku) return;
      if (li !== desde[0] && !desde.includes(l.splitFromLineIndex)) return;
      const abierta = quedan.get(l) ?? num(l.qtyOpen);
      const n = Math.max(0, Math.min(faltan, abierta));
      quedan.set(l, abierta - n);
      faltan -= n;
      devueltas[i] += n;
    });
  }
  const vigentes = copia.lines.map(({ asigRefs }) =>
    asigRefs.reduce((s, r) => s + Math.max(0, num(r?.qtyAsignada)), 0)
  );
  return { devueltas, vigentes };
}

/**
 * Suma al descuento del backorder viejo lo que volvió de asignado a backorder y
 * el pedido pide de nuevo. Lo ya descontado por entregado cuenta: nunca dos
 * veces. Los SKUs decididos en este envío ya lo tienen en cuenta en su plan.
 * Modifica `porSku`.
 * @param {{ renglones: Renglon[], pedidos: any[], decision: Decision|null,
 *   porSku: Record<string, number>, confirmadaPorLinea: Map<any, number>,
 *   asignadasVigentes: (linea: any, sku: string) => number }} a
 */
export function descontarDevueltas(a) {
  const { renglones, decision, porSku, confirmadaPorLinea, asignadasVigentes } = a;
  const { devueltas } = devueltasPorRenglon(renglones, a.pedidos);
  /** @type {Map<string, { volvieron: number, descontadas: number }>} */
  const totales = new Map();
  renglones.forEach(({ linea, sku, asignadas }, i) => {
    if (decision?.frescas.has(sku)) return;
    const decidido = !!decision?.decididas.has(sku);
    const clave = decidido ? sku : String(linea.sku).toUpperCase();
    const vigentes = asignadasVigentes(linea, clave);
    const t = totales.get(clave) || {
      volvieron: 0,
      descontadas: decidido ? 0 : num(porSku[clave]),
    };
    t.volvieron += Math.min(devueltas[i], Math.max(0, asignadas - vigentes));
    // Con decisión, lo suelto se descuenta aparte: lo devuelto se compara solo con lo asignado.
    if (decidido) {
      const deAsignadas = Math.min(asignadas, confirmadaPorLinea.get(linea) || 0);
      t.descontadas += Math.max(0, deAsignadas - vigentes);
    }
    totales.set(clave, t);
  });
  for (const [clave, { volvieron, descontadas }] of totales) {
    if (volvieron > descontadas) porSku[clave] = num(porSku[clave]) + volvieron - descontadas;
  }
}

/**
 * Registro en `operations_log`, dentro de la transacción: queda solo si se
 * confirma, y una sola vez.
 * @param {any} tx
 * @param {{ deps: any, payload: any, decision: Decision, pedidoId: string|null, now: number }} a
 */
export function registrarDecision(tx, { deps, payload, decision, pedidoId, now }) {
  const log = () => deps.fbDb.collection('operations_log').doc();
  const userUid = String(deps.callerUid || payload.ownerUid || '');
  const timestamp = new Date(now);
  const { origen, cardCode, orderNumber } = payload;
  /** @param {string} action @param {string[]} productos */
  const auditoria = (action, productos) =>
    camposAuditoria({
      action,
      entityType: 'pedidos',
      orderNumber,
      userEmail: payload.ownerEmail,
      userRole: deps.callerRole,
      cardCode,
      productos,
    });
  if (decision.cambios.length) {
    tx.set(log(), {
      ...armarRegistro({
        userUid,
        cardCode,
        via: origen === 'manual_backorder' ? 'generar_backorder' : 'confirmacion',
        requestId: payload.draftId,
        timestamp,
        cambios: decision.cambios,
      }),
      pedidoId,
      waitlistId: payload.waitlistOrigenId || null,
      orderNumber: orderNumber ?? null,
      ...auditoria('backorder_carga', decision.cambios.map(textoDeCambio)),
    });
  }
  if (decision.sinDecision.length) {
    tx.set(log(), {
      type: 'backorder_carga_sin_decision',
      userUid,
      cardCode: String(cardCode).trim(),
      origen,
      clientVersion: payload.clientVersion,
      skus: decision.sinDecision,
      timestamp,
      ...auditoria('backorder_carga_sin_decision', decision.sinDecision),
    });
  }
}
