// @ts-check
/**
 * Órdenes de SAP cargadas sin partir de la oferta. Sin ese enlace la app no
 * puede saber a qué pedido corresponden: propone los que más se parecen y una
 * persona confirma. Nunca vincula sola, porque un mismo cliente puede tener
 * dos pedidos parecidos.
 *
 * La lista guarda solo identificadores y unidades; los datos del cliente los
 * pone el Planner según el rol.
 */
import {
  evaluatePedidoCreadoEnParejaInterno,
  INTERNO_FUERA_DE_PAREJA,
  INTERNO_FUERA_DE_PAREJA_MESSAGE,
  makeGetRoleDoc,
} from './interno-scope.js';
import { sapGet, sapLogin, sapLogout } from './sap-sl-client.js';

const LISTA = 'app_config/planner_ordenes_sugeridas';
const ESTADO_FACTURAS = 'app_config/sap_sync_state';
const PARECIDO_MINIMO = 0.5;
const MAX_POR_ORDEN = 3;
const VIGENCIA_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_PAGINAS_FACTURAS = 15;
// Líneas que no viajaron en la oferta (mismo criterio que applyInvoiceMatch).
const NO_ENVIADAS = ['BO', 'ASIG', 'cancelled', 'recycled', 'closed_stale', 'legacy'];

/** @param {any[]} filas @param {string} codigo @param {string} cantidad */
function unidades(filas, codigo, cantidad) {
  /** @type {Map<string, number>} */
  const out = new Map();
  for (const f of filas) {
    const sku = String(f?.[codigo] || '')
      .trim()
      .toUpperCase();
    const n = Number(f?.[cantidad]) || 0;
    if (sku && n > 0) out.set(sku, (out.get(sku) || 0) + n);
  }
  return out;
}

/** @param {Map<string, number>} m */
const total = (m) => [...m.values()].reduce((s, n) => s + n, 0);

/** Abierto, con oferta en SAP, sin orden y sin facturar. @param {any} p */
function esperaOrden(p) {
  const t = p.transferidoSAP || {};
  return (
    !p.closedAt &&
    Number(t.docEntry) > 0 &&
    !t.orderDocEntry &&
    !(p.lines || []).some((/** @type {any} */ l) => Number(l?.qtyInvoiced) > 0)
  );
}

/**
 * Agrega a la lista las órdenes sin oferta que se parecen a un pedido abierto
 * del mismo cliente.
 * @param {{ fbDb: any }} deps
 * @param {any[]} ordenes
 * @param {Date} ahora
 * @returns {Promise<number>}
 */
export async function sugerirOrdenes(deps, ordenes, ahora) {
  const sueltas = ordenes.filter(
    (o) =>
      String(o.Cancelled) !== 'tYES' &&
      o.CardCode &&
      Array.isArray(o.DocumentLines) &&
      !o.DocumentLines.some((/** @type {any} */ l) => Number(l?.BaseType) === 23)
  );
  if (!sueltas.length) return 0;

  /** @type {Map<string, Array<{id: string, data: any}>>} */
  const porCliente = new Map();
  const clientes = [...new Set(sueltas.map((o) => String(o.CardCode)))];
  for (let i = 0; i < clientes.length; i += 30) {
    const snap = await deps.fbDb
      .collection('pedidos')
      .where('clientCardCode', 'in', clientes.slice(i, i + 30))
      .get();
    snap.forEach((/** @type {any} */ d) => {
      const data = d.data() || {};
      const lista = porCliente.get(data.clientCardCode) || [];
      lista.push({ id: d.id, data });
      porCliente.set(data.clientCardCode, lista);
    });
  }

  /** @type {any[]} */
  const nuevas = [];
  for (const o of sueltas) {
    const pedidos = porCliente.get(String(o.CardCode)) || [];
    const orderDocEntry = Number(o.DocEntry);
    if (pedidos.some((p) => Number(p.data.transferidoSAP?.orderDocEntry) === orderDocEntry)) {
      continue;
    }
    const enOrden = unidades(o.DocumentLines, 'ItemCode', 'Quantity');
    const parecidos = [];
    for (const { id, data } of pedidos) {
      if (!esperaOrden(data)) continue;
      const enOferta = unidades(
        (data.lines || []).filter((/** @type {any} */ l) => !NO_ENVIADAS.includes(l?.state)),
        'code',
        'qty'
      );
      let iguales = 0;
      for (const [sku, n] of enOrden) iguales += Math.min(n, enOferta.get(sku) || 0);
      const parecido = iguales / Math.max(total(enOrden), total(enOferta), 1);
      if (parecido < PARECIDO_MINIMO) continue;
      parecidos.push({
        parecido,
        item: {
          pedidoId: id,
          sqDocNum: Number(data.transferidoSAP.docNum) || null,
          orderDocEntry,
          orderDocNum: Number(o.DocNum) || null,
          iguales,
          enOrden: total(enOrden),
          enOferta: total(enOferta),
          detectadaAt: ahora.toISOString(),
        },
      });
    }
    parecidos.sort((a, b) => b.parecido - a.parecido);
    nuevas.push(...parecidos.slice(0, MAX_POR_ORDEN).map((x) => x.item));
  }
  if (!nuevas.length) return 0;

  const ref = deps.fbDb.doc(LISTA);
  await deps.fbDb.runTransaction(async (/** @type {any} */ tx) => {
    const revisadas = new Set(nuevas.map((x) => x.orderDocEntry));
    const previas = ((await tx.get(ref)).data()?.items || []).filter(
      (/** @type {any} */ x) =>
        !revisadas.has(x.orderDocEntry) && ahora.getTime() - Date.parse(x.detectadaAt) < VIGENCIA_MS
    );
    tx.set(ref, { items: [...previas, ...nuevas] });
  });
  return nuevas.length;
}

/** @param {string} errorCode @param {string} message */
const rechazo = (errorCode, message) => ({ ok: false, errorCode, message });

/**
 * Estado actual de la orden y facturas que ya se hicieron desde ella: el
 * cursor de facturas pudo pasarlas antes de que existiera el vínculo.
 * @param {any} deps
 * @param {number} orderDocEntry
 */
async function leerOrden(deps, orderDocEntry) {
  const session = await sapLogin(deps);
  try {
    const r = await sapGet(
      session,
      `/b1s/v1/Orders(${orderDocEntry})?$select=DocEntry,DocNum,DocDate,CardCode,Cancelled`,
      deps
    );
    const orden = r.body;
    const desde = String(orden?.DocDate || '').slice(0, 10);
    if (r.status !== 200 || !orden?.CardCode || !/^\d{4}-\d{2}-\d{2}$/.test(desde)) {
      throw new Error(`Orders status=${r.status}`);
    }
    if (String(orden.Cancelled) === 'tYES') return { anulada: true, orden, facturas: [] };
    const cliente = String(orden.CardCode).replace(/'/g, "''");
    /** @type {number[]} */
    const facturas = [];
    let ultimo = 0;
    for (let i = 0; i < MAX_PAGINAS_FACTURAS; i++) {
      const filtro = `CardCode eq '${cliente}' and DocDate ge '${desde}' and DocEntry gt ${ultimo}`;
      const f = await sapGet(
        session,
        `/b1s/v1/Invoices?$filter=${encodeURIComponent(filtro)}` +
          `&$select=${encodeURIComponent('DocEntry,DocumentLines')}&$orderby=DocEntry`,
        deps
      );
      if (f.status !== 200 || !Array.isArray(f.body?.value)) {
        throw new Error(`Invoices status=${f.status}`);
      }
      for (const x of f.body.value) {
        ultimo = Math.max(ultimo, Number(x.DocEntry) || 0);
        const esDeLaOrden = (x.DocumentLines || []).some(
          (/** @type {any} */ l) =>
            Number(l.BaseType) === 17 && Number(l.BaseEntry) === orderDocEntry
        );
        if (esDeLaOrden) facturas.push(Number(x.DocEntry));
      }
      if (f.body.value.length < 20) return { anulada: false, orden, facturas };
    }
    throw new Error('Invoices: demasiadas para revisar');
  } finally {
    await sapLogout(session, deps);
  }
}

/**
 * Vincula o descarta una propuesta. Solo acepta las que están en la lista.
 * @param {{ fbDb: any, fetch: any, sapConfig: any, now?: () => Date, log?: (m: string, x?: any) => void }} deps
 * @param {{ pedidoId?: unknown, orderDocEntry?: unknown, accion?: unknown }} payload
 * @param {{ uid: string, role: string | null }} auth Rol leído en el servidor.
 * @returns {Promise<{ ok: boolean, errorCode?: string, message?: string }>}
 */
export async function resolverSugerencia(deps, payload, auth) {
  const { pedidoId, orderDocEntry, accion } = payload || {};
  if (!['admin', 'gerente', 'interno'].includes(String(auth.role))) {
    return rechazo('PERMISSION_DENIED', 'Tu usuario no puede vincular órdenes.');
  }
  if (
    typeof pedidoId !== 'string' ||
    !pedidoId ||
    pedidoId.includes('/') ||
    !Number.isInteger(orderDocEntry) ||
    (accion !== 'vincular' && accion !== 'descartar')
  ) {
    return rechazo('VALIDATION_ERROR', 'No se pudo leer el pedido. Volvé a abrir Config.');
  }
  if (auth.role === 'interno') {
    const pedido = (await deps.fbDb.collection('pedidos').doc(pedidoId).get()).data();
    const getRoleDoc = makeGetRoleDoc(deps.fbDb);
    const r = await evaluatePedidoCreadoEnParejaInterno({
      callerUid: auth.uid,
      pedido,
      getRoleDoc,
    });
    if (!r.ok) return rechazo(INTERNO_FUERA_DE_PAREJA, INTERNO_FUERA_DE_PAREJA_MESSAGE);
  }
  const ordenId = Number(orderDocEntry);
  const listaRef = deps.fbDb.doc(LISTA);
  const esEsta = (/** @type {any} */ x) => x.pedidoId === pedidoId && x.orderDocEntry === ordenId;
  const yaNoEsta = rechazo('NOT_FOUND', 'Esa propuesta ya no está. Volvé a abrir Config.');

  if (accion === 'descartar') {
    return deps.fbDb.runTransaction(async (/** @type {any} */ tx) => {
      const items = (await tx.get(listaRef)).data()?.items || [];
      if (!items.some(esEsta)) return yaNoEsta;
      tx.set(listaRef, { items: items.filter((/** @type {any} */ x) => !esEsta(x)) });
      return { ok: true };
    });
  }

  if (!((await listaRef.get()).data()?.items || []).some(esEsta)) return yaNoEsta;
  let sap;
  try {
    sap = await leerOrden(deps, ordenId);
  } catch (e) {
    deps.log?.('[planner-ordenes] SAP sin respuesta al vincular', { err: String(e) });
    return rechazo('SAP_UNAVAILABLE', 'SAP no respondió. No se cambió nada; probá de nuevo.');
  }
  if (sap.anulada) {
    return rechazo('ORDER_CANCELLED', 'Esa orden está anulada en SAP. No se vinculó.');
  }

  const pedidos = deps.fbDb.collection('pedidos');
  const pedidoRef = pedidos.doc(pedidoId);
  const facturasRef = deps.fbDb.doc(ESTADO_FACTURAS);
  return deps.fbDb.runTransaction(async (/** @type {any} */ tx) => {
    const items = (await tx.get(listaRef)).data()?.items || [];
    const pedido = (await tx.get(pedidoRef)).data();
    const releer = (await tx.get(facturasRef)).data()?.recheckInvoiceDocEntries || [];
    const usada = await tx.get(pedidos.where('transferidoSAP.orderDocEntry', '==', ordenId));
    if (!items.some(esEsta)) return yaNoEsta;
    if (!pedido || !esperaOrden(pedido)) {
      return rechazo('PEDIDO_CHANGED', 'El pedido cambió y ya no espera una orden.');
    }
    let ocupada = false;
    usada.forEach(() => {
      ocupada = true;
    });
    if (ocupada) return rechazo('ORDER_IN_USE', 'Esa orden ya está en otro pedido.');

    const at = (deps.now ? deps.now() : new Date()).toISOString();
    tx.update(pedidoRef, {
      'transferidoSAP.orderDocEntry': ordenId,
      'transferidoSAP.orderDocNum': Number(sap.orden.DocNum) || null,
      'transferidoSAP.orderSyncedAt': at,
      'transferidoSAP.orderLinkedManually': { at, by: auth.uid },
    });
    tx.set(listaRef, {
      items: items.filter(
        (/** @type {any} */ x) => x.pedidoId !== pedidoId && x.orderDocEntry !== ordenId
      ),
    });
    if (sap.facturas.length) {
      const recheckInvoiceDocEntries = [...new Set([...releer.map(Number), ...sap.facturas])];
      tx.set(facturasRef, { recheckInvoiceDocEntries }, { merge: true });
    }
    return { ok: true };
  });
}
