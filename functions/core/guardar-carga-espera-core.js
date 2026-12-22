// @ts-check
/**
 * Guardar una carga en lista de espera, decidiendo el backorder repetido.
 *
 * Todo en una transacción: relee, valida las decisiones, baja el backorder de
 * los pedidos, crea o unifica la orden en espera (§42: una abierta por cliente)
 * y deja el registro. Un rechazo no escribe nada.
 *
 * Reemplaza en el servidor a `_createOrUnifyWaitlistPayload` (index.html).
 */
import { calcularFilas, marcaVigente, normSku, skuDe, sueltasDe } from './backorder-carga.js';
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
  sinUndefined,
  textoDeCambio,
  validarDecisiones,
} from './backorder-carga-io.js';
import { armarItems, itemsDeEspera, leerEntrada } from './carga-espera-items.js';
import { marcaOrdenRef } from './commit-backorder-carga.js';
import {
  evaluateWaitlistScopeInterno,
  INTERNO_FUERA_DE_PAREJA,
  INTERNO_FUERA_DE_PAREJA_MESSAGE,
  makeGetRoleDoc,
} from './interno-scope.js';
import { findOpenWaitlistsForClient } from './open-waitlists.js';
import { unirRecomendados } from './recomendados-marca.js';

/** @typedef {import('./carga-espera-items.js').Decidida} Decidida */

/** @param {string} errorCode @param {string} message @param {any} [data] */
const rechazo = (errorCode, message, data) => ({
  ok: false,
  errorCode,
  message,
  ...(data && { data }),
});

const ESPERA_AJENA_MESSAGE =
  'Este cliente ya tiene una orden en espera que la cargó otra persona y no la podés modificar. Pedile a quien la cargó que agregue los productos, o avisale a Mariano.';

/**
 * Órdenes en espera abiertas del cliente, la más nueva primero.
 * @param {any} tx
 * @param {any} fbDb
 * @param {string} cardCode
 * @returns {Promise<any[]>}
 */
async function leerAbiertas(tx, fbDb, cardCode) {
  if (!cardCode) return [];
  const snap = await tx.get(
    fbDb.collection('revision_waitlist').where('clientCardCode', '==', cardCode)
  );
  const docs = snap.docs.map((/** @type {any} */ d) => ({ ...d.data(), _id: d.id, ref: d.ref }));
  return findOpenWaitlistsForClient(cardCode, null, docs);
}

/**
 * Esta función no pasa por firestore.rules: repite sus límites. El vendedor
 * modifica las órdenes que cargó él y las de sus clientes.
 * @param {any} ctx
 * @param {any[]} abiertas
 * @returns {Promise<string|null>} id de la primera orden que no puede modificar
 */
async function fueraDeAlcance({ auth, getRoleDoc }, abiertas) {
  if (auth.role === 'admin' || auth.role === 'gerente') return null;
  if (auth.role !== 'interno') {
    const suya = (/** @type {any} */ w) =>
      [w.ownerUid, w.cargadoPorUid].includes(auth.uid) ||
      (auth.role === 'vendedor' && w.assignedVendorUid === auth.uid);
    const ajena = abiertas.find((w) => !suya(w));
    return ajena ? ajena._id : null;
  }
  for (const waitlist of abiertas) {
    const r = await evaluateWaitlistScopeInterno({ callerUid: auth.uid, waitlist, getRoleDoc });
    if (!r.ok) return waitlist._id;
  }
  return null;
}

/**
 * Un SKU de "otros" que espera con una entrega ya decidida la conserva, hasta
 * lo que el usuario dejó. Si parte de lo suelto no tiene marca vigente, nadie
 * eligió cuánto entregar: baja la cantidad y queda sin marca.
 * @param {any} o decisión resuelta
 * @param {import('./backorder-carga.js').Fila} fila
 * @param {boolean} sinMarca
 * @returns {Decidida}
 */
function otroDecidido(o, fila, sinMarca) {
  const e = sinMarca ? 0 : Math.min(fila.eInicial, o.q);
  const n = fila.w - o.quitarDeEspera;
  return {
    sku: o.sku,
    x: o.x,
    y: 0,
    e,
    q: o.q - e,
    n,
    qtyRenglon: Math.max(e, n),
    quitarDePedidos: o.quitarDePedidos,
    sinMarca,
  };
}

/**
 * Lee pedidos y stock, y valida las decisiones contra el estado actual.
 * @param {any} tx
 * @param {any} ctx
 * @param {any[]} abiertas
 * @returns {Promise<any>} `{ ok: true, decididas, porPedido, quitado }` o el rechazo
 */
async function decidir(tx, { fbDb, auth, getRoleDoc, entrada, meta, modo }, abiertas) {
  const { orden, items, cardCode, excluirPedidoId } = entrada;
  const pedidos = (await leerPedidosCliente(tx, fbDb, cardCode)).filter(
    (p) => p.id !== excluirPedidoId
  );
  const espera = abiertas.flatMap(itemsDeEspera);
  const lineas = pedidos.flatMap((p) => (Array.isArray(p.lines) ? p.lines : []));
  const libre = await leerLibre(tx, fbDb, [...items, ...espera, ...lineas].map(skuDe));
  const nuevas = items.map((/** @type {any} */ it) => ({
    sku: it.code,
    desc: it.desc,
    qty: it.qty,
  }));
  const filas = calcularFilas({ pedidos, espera, nuevas, libre });

  /** @type {Record<string, boolean>} */
  const permisos = {};
  for (const f of [...filas.repetidos, ...filas.otros]) {
    const ids = new Set(f.origenes.map((o) => o.pedidoId));
    const conSku = pedidos.filter((p) => ids.has(p.id));
    const esperas = abiertas.filter((o) =>
      itemsDeEspera(o).some((it) => skuDe(it) === f.sku && sueltasDe(it) > 0)
    );
    permisos[f.sku] = await puedeBajar({ auth, pedidos: conSku, esperas, getRoleDoc });
  }
  /** @type {boolean|undefined} */
  let ajeno;
  const esAjeno = async () => {
    ajeno ??= await esClienteAjeno({ fbDb, auth, cardCode, docs: [...pedidos, ...abiertas] });
    return ajeno;
  };
  /** @param {string} errorCode @param {string[]} skus */
  const rechazar = async (errorCode, skus) => {
    const { clientName } = orden;
    const data = datosDeRechazo({
      clientName,
      ...filas,
      permisos,
      skus,
      ajeno: await esAjeno(),
      modo,
    });
    return { ok: false, errorCode, ...(data && { data }) };
  };

  const { decisiones, otros } = entrada;
  // Acertar una cantidad de un cliente ajeno no puede responder distinto que errarla.
  // Apagado no muestra los repetidos: ahí tampoco se responde por ellos.
  const aCiegas = modo === 'apagado' ? [...decisiones, ...otros] : otros;
  if (aCiegas.length && (await esAjeno())) {
    return rechazar(
      'BO_DECISION_INVALID',
      aCiegas.map((/** @type {any} */ o) => normSku(o?.sku))
    );
  }
  // Apagado no pregunta: solo se valida lo que el usuario llegó a decidir.
  const enviados = new Set(decisiones.map((/** @type {any} */ d) => normSku(d?.sku)));
  const repetidos =
    modo === 'apagado' ? filas.repetidos.filter((f) => enviados.has(f.sku)) : filas.repetidos;
  const r = validarDecisiones({ filas: { ...filas, repetidos }, decisiones, otros, permisos });
  if (!r.ok) return rechazar(r.errorCode, r.skus);

  const otrasFilas = new Map(filas.otros.map((f) => [f.sku, f]));
  const sinMarca = new Set(
    espera.filter((it) => sueltasDe(it) > 0 && !marcaVigente(it)).map(skuDe)
  );
  /** @type {Decidida[]} */
  const decididas = [
    ...r.resueltas.repetidos,
    ...r.resueltas.otros.map((o) =>
      otroDecidido(o, /** @type {any} */ (otrasFilas.get(o.sku)), sinMarca.has(o.sku))
    ),
  ];
  const bajas = aplicarBajas({
    pedidos,
    bajas: decididas.map((d) => ({ sku: d.sku, quitar: d.quitarDePedidos })),
    meta,
  });
  if (!bajas.ok) return rechazar('BO_DECISION_STALE', bajas.skus);
  return { ok: true, decididas, porPedido: bajas.porPedido, quitado: bajas.quitado };
}

/**
 * Unión de `pedidosOrigenes` sin repetir (pedido, línea).
 * @param {any[]} ordenes
 * @returns {any[]}
 */
function unirOrigenes(ordenes) {
  const porClave = new Map();
  for (const r of ordenes.flatMap((o) =>
    Array.isArray(o.pedidosOrigenes) ? o.pedidosOrigenes : []
  )) {
    const clave = `${r?.pedidoId}|${r?.lineIndex ?? ''}`;
    if (r?.pedidoId && !porClave.has(clave)) porClave.set(clave, r);
  }
  return [...porClave.values()];
}

/**
 * Cambios de la orden que se conserva: mantiene número, vendedor y fecha.
 * @param {any} ctx
 * @param {any[]} abiertas
 * @param {any[]} items
 */
function cambiosUnificada({ entrada, meta, ahora, recomendados }, abiertas, items) {
  const [target, ...otras] = abiertas;
  const { orden, sourceLabel } = entrada;
  const origenes = unirOrigenes(abiertas);
  /** @param {any} o @param {string} source */
  const aporte = (o, source) => ({
    orderNumber: Number(o.orderNumber) || 0,
    source,
    timestamp: meta.at,
    by: meta.by,
  });
  const sinVendedor = !String(target.assignedVendorUid || '').trim();
  return {
    items,
    unifiedFrom: [
      ...(Array.isArray(target.unifiedFrom) ? target.unifiedFrom : []),
      aporte(orden, sourceLabel),
      ...otras.map((o) => aporte(o, 'unificacion_absorbida')),
    ],
    updatedAt: ahora,
    ...unirRecomendados([...abiertas, { recomendados }]),
    ...(origenes.length && {
      pedidosOrigenes: origenes,
      ...(!target.source && { source: 'stock-asignado-batch' }),
    }),
    // §44: una orden vieja sin vendedor toma el del cliente, ya resuelto en la carga.
    ...(sinVendedor &&
      orden.vendorAssigned && {
        vendorAssigned: orden.vendorAssigned,
        ownerVendor: orden.vendorAssigned,
        assignedVendorUid: orden.assignedVendorUid || '',
        assignedVendorEmail: orden.assignedVendorEmail || '',
      }),
  };
}

/**
 * ¿Todo lo que tenía la orden quedó en el registro? Un renglón dañado (sin
 * código o sin cantidad) puede perderse al unificar sin que nadie lo decida.
 * @param {any} orden
 * @param {Decidida[]} decididas
 */
function todoRegistrado(orden, decididas) {
  const skus = new Set(decididas.map((d) => d.sku));
  return (
    (orden.items == null || Array.isArray(orden.items)) &&
    itemsDeEspera(orden).every((it) => skus.has(skuDe(it)) && Number(it.qty) > 0)
  );
}

/**
 * Crea, unifica o borra la orden en espera y actualiza el cierre de §42.
 * @param {any} tx
 * @param {any} ctx
 * @param {{ abiertas: any[], items: any[], decididas: Decidida[], lockSnap: any }} a
 * @returns {any} respuesta para quien llamó
 */
function escribirOrden(tx, ctx, { abiertas, items, decididas, lockSnap }) {
  const { fbDb, auth, entrada, meta, ahora } = ctx;
  const { orden, cardCode } = entrada;
  const [target, ...otras] = abiertas;
  const sinOrden = items.length === 0;
  const consumida = { stage: 'consumed', closedAt: meta.at, updatedAt: ahora };
  const ref = target ? target.ref : fbDb.collection('revision_waitlist').doc();

  if (target && sinOrden) {
    // Cerrada con renglones seguiría contando en los reportes: se borra, y la
    // marca evita que un borrador viejo la cargue de nuevo.
    if (todoRegistrado(target, decididas)) tx.delete(ref);
    else tx.update(ref, { ...consumida, closedReason: 'ajuste-backorder-carga' });
    tx.set(marcaOrdenRef(fbDb, target._id), {
      tipo: 'orden_procesada',
      waitlistId: target._id,
      pedidoId: null,
      requestId: meta.requestId,
      createdAt: meta.at,
    });
  } else if (target) {
    tx.update(ref, sinUndefined(cambiosUnificada(ctx, abiertas, items)));
  } else if (!sinOrden) {
    const nueva = {
      ...orden,
      ownerUid: auth.uid,
      ownerEmail: auth.email || '',
      cargadoPorUid: auth.uid,
      cargadoPorEmail: auth.email || '',
      items,
      ...unirRecomendados([{ recomendados: ctx.recomendados }]),
      createdAt: ahora,
      updatedAt: ahora,
    };
    tx.set(ref, sinUndefined(nueva));
  }
  for (const o of otras) {
    tx.update(o.ref, {
      ...consumida,
      closedReason: 'unified_into_v42',
      unifiedInto: target._id,
      unifiedIntoOrderNumber: target.orderNumber || null,
    });
  }

  if (lockSnap && (target || !sinOrden)) {
    const unifica = otras.length ? 'unify_and_absorb' : 'unify';
    const cierre = {
      cardCode,
      waitlistId: sinOrden ? null : ref.id,
      updatedAt: meta.at,
      updatedBy: auth.uid,
      lastOperation: sinOrden ? 'close' : target ? unifica : 'create',
      _version: 1,
    };
    if (lockSnap.exists) tx.update(lockSnap.ref, cierre);
    else tx.set(lockSnap.ref, cierre);
  }

  const unified = !!target && !sinOrden;
  return {
    ok: true,
    waitlistId: sinOrden ? null : ref.id,
    unified,
    ...(unified && { targetOrderNumber: target.orderNumber ?? null }),
    absorbedOrderNumbers: otras.map((o) => o.orderNumber).filter(Boolean),
    sinOrden,
  };
}

/**
 * Registro en `operations_log`: las decisiones y, aparte, la unificación.
 * @param {any} tx
 * @param {any} ctx
 * @param {{ abiertas: any[], decididas: Decidida[], quitado: any, respuesta: any }} a
 */
function registrar(
  tx,
  { fbDb, auth, entrada, ahora },
  { abiertas, decididas, quitado, respuesta }
) {
  const { cardCode, requestId, orden, items, sourceLabel } = entrada;
  const [target, ...otras] = abiertas;
  const log = () => fbDb.collection('operations_log').doc();
  const comun = { userUid: auth.uid, cardCode, requestId, timestamp: ahora };
  if (decididas.length) {
    const cambios = decididas.map((d) => ({ ...d, quitado: quitado[d.sku] }));
    const creada = respuesta.sinOrden ? null : (orden.orderNumber ?? null);
    // Si la orden abierta quedó vacía y se borró, igual se informa cuál era.
    const orderNumber = target ? (target.orderNumber ?? null) : creada;
    tx.set(log(), {
      ...armarRegistro({ ...comun, via: 'lista_espera', cambios }),
      waitlistId: target ? target._id : respuesta.waitlistId,
      orderNumber,
      ...camposAuditoria({
        action: 'backorder_carga',
        entityType: 'revision_waitlist',
        orderNumber,
        userEmail: auth.email,
        userRole: auth.role,
        cardCode,
        productos: cambios.map(textoDeCambio),
      }),
    });
  }
  if (target) {
    tx.set(log(), {
      ...comun,
      type: 'waitlist_unificar_v42',
      source: sourceLabel,
      waitlistId: target._id,
      targetOrderNumber: target.orderNumber ?? null,
      incomingItems: items.length,
      absorbedCount: otras.length,
      absorbedOrderNumbers: respuesta.absorbedOrderNumbers,
      cerrada: respuesta.sinOrden,
    });
  }
}

/**
 * @param {any} tx
 * @param {any} ctx
 * @returns {Promise<any>}
 */
async function guardarEnTx(tx, ctx) {
  const { fbDb, auth, entrada, meta, modo } = ctx;
  const { cardCode, requestId, decisiones, otros } = entrada;

  // ---- Lecturas ----
  const envioRef = fbDb.collection('pedido_draft_locks').doc(`espera_${requestId}`);
  const envio = await tx.get(envioRef);
  if (envio.exists) {
    const previo = envio.data() || {};
    return previo.uid === auth.uid
      ? { ...previo.respuesta, repetida: true }
      : rechazo('PERMISSION_DENIED', 'Este envío es de otro usuario. Volvé a cargar el pedido.');
  }
  const abiertas = await leerAbiertas(tx, fbDb, cardCode);
  const lockSnap = cardCode
    ? await tx.get(fbDb.collection('revision_waitlist_locks').doc(cardCode))
    : null;

  const ajena = await fueraDeAlcance(ctx, abiertas);
  if (ajena) {
    const data = { waitlistFueraDeAlcance: ajena };
    return auth.role === 'interno'
      ? rechazo(INTERNO_FUERA_DE_PAREJA, INTERNO_FUERA_DE_PAREJA_MESSAGE, data)
      : rechazo('PERMISSION_DENIED', ESPERA_AJENA_MESSAGE, data);
  }
  const [target, ...otras] = abiertas;
  if (target && entrada.unificarCon !== target._id) {
    const data = {
      waitlistId: target._id,
      orderNumber: target.orderNumber ?? null,
      otras: otras.length,
    };
    return { ok: false, errorCode: 'UNIFICAR_REQUERIDO', data };
  }
  // Sin código de SAP no hay contra qué comparar. Apagado no pregunta, pero si
  // el usuario ya decidió se respeta.
  const hayQueDecidir =
    cardCode && (modo !== 'apagado' || decisiones.length > 0 || otros.length > 0);
  const decision = hayQueDecidir
    ? await decidir(tx, ctx, abiertas)
    : { ok: true, decididas: [], porPedido: new Map(), quitado: {} };
  if (!decision.ok) return decision;
  const { decididas, porPedido, quitado } = decision;
  const items = armarItems({ abiertas, nuevos: entrada.items, decididas, requestId });

  // ---- Escrituras ----
  for (const { ref, lines, historial } of porPedido.values()) {
    tx.update(ref, {
      lines,
      repartoHistory: historial,
      lastRepartoAt: meta.at,
      lastRepartoBy: meta.by,
    });
  }
  const respuesta = escribirOrden(tx, ctx, { abiertas, items, decididas, lockSnap });
  registrar(tx, ctx, { abiertas, decididas, quitado, respuesta });
  tx.set(envioRef, { uid: auth.uid, cardCode, respuesta, createdAt: meta.at });
  return respuesta;
}

/**
 * @param {{ fbDb: any, now?: () => Date, getRoleDoc?: (uid: string) => Promise<any>, recomendados?: any[] }} deps
 *   `recomendados`: marca de Pedidos recomendados. Va por acá y no en el payload: no la elige el navegador.
 * @param {any} payload `{ requestId, orden, sourceLabel, decisiones?, otros?, unificarCon?, excluirPedidoId? }`
 * @param {{ uid: string, email: string, role: string }} auth Rol leído en el servidor.
 * @returns {Promise<any>} `{ ok: true, waitlistId, unified, targetOrderNumber?, absorbedOrderNumbers, sinOrden }`
 *   (más `repetida: true` si ese envío ya se había guardado) o `{ ok: false, errorCode, message?, data? }`
 */
export async function guardarCargaEsperaCore(deps, payload, auth) {
  const entrada = leerEntrada(payload);
  if (!entrada.ok) return entrada;
  const { fbDb } = deps;
  const ahora = deps.now ? deps.now() : new Date();
  const ctx = {
    fbDb,
    auth,
    entrada,
    ahora,
    recomendados: deps.recomendados,
    getRoleDoc: deps.getRoleDoc || makeGetRoleDoc(fbDb),
    modo: await leerModo(fbDb),
    meta: {
      at: ahora.toISOString(),
      by: auth.email || auth.uid,
      requestId: entrada.requestId,
    },
  };
  return fbDb.runTransaction((/** @type {any} */ tx) => guardarEnTx(tx, ctx));
}
