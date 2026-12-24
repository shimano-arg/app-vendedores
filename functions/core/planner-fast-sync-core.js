// @ts-check
/**
 * Consulta rápida del Planner: cada minuto le pide a SAP solo los documentos
 * posteriores al último visto y actualiza solo los pedidos que corresponden.
 *
 * No reemplaza a las revisiones completas (cada 15 minutos; cobros, cada hora),
 * que siguen siendo la red de seguridad. Por eso un error se registra y el
 * cursor avanza igual: lo que falle acá lo recupera la revisión completa.
 */
import { findPedidosBySqDocEntry, syncSapInvoices } from './invoice-sync-core.js';
import { sugerirOrdenes } from './planner-ordenes-sueltas-core.js';
import { sapGet, sapLogin, sapLogout } from './sap-sl-client.js';
import {
  applyPaymentUpdate,
  armarReparto,
  cobroTerminado,
  leerImportes,
  participaDeCobros,
} from './sync-sap-payments-core.js';
import { persistLinkedOrder } from './sync-sap-quotation-closures-core.js';

const ESTADO = 'app_config/planner_fast_sync';
const PAGINA = 20; // Service Layer no entrega más por página.
const MAX_PAGINAS = 5;
// La primera vez, cuántas órdenes ya pasadas se miran para sugerir vínculos.
const ORDENES_PREVIAS = 300;
const CAMPOS_ORDEN = 'DocEntry,DocNum,CardCode,Cancelled,DocumentLines';
const ESPERA_INGRESO_MS = 10 * 60 * 1000;
const ESPERA_COBROS_MS = 6 * 60 * 60 * 1000;

/**
 * @typedef {Object} FastSyncDeps
 * @property {(url: string, init?: RequestInit) => Promise<Response>} fetch
 * @property {{ url: string, companyDB: string, userName: string, password: string }} sapConfig
 * @property {any} fbDb
 * @property {any} [FieldValue]
 * @property {(msg: string, extra?: Record<string, unknown>) => void} [log]
 * @property {() => Date} [now]
 * @property {{tomar: (d: any) => Promise<any>, devolver: (s: any, ok: boolean, d: any) => Promise<void>}} [sesion]
 *   sesión reusada (mejora de velocidad 4); sin esto, Login y Logout en cada vuelta.
 */

/** @param {any} session @param {FastSyncDeps} deps @param {string} consulta */
async function listar(session, deps, consulta) {
  const r = await sapGet(session, `/b1s/v1/${consulta}`, deps);
  if (r.status !== 200 || !Array.isArray(r.body?.value)) {
    throw new Error(`${consulta.split('?')[0]} status=${r.status}`);
  }
  return /** @type {any[]} */ (r.body.value);
}

/**
 * Documentos posteriores al cursor. Sin cursor (primera corrida) solo averigua
 * desde dónde seguir: lo anterior ya lo cubre la revisión completa.
 * @param {any} session
 * @param {FastSyncDeps} deps
 * @param {string} entidad
 * @param {string} campos
 * @param {number | undefined} cursor
 */
async function documentosNuevos(session, deps, entidad, campos, cursor) {
  if (cursor === undefined) {
    const filas = await listar(
      session,
      deps,
      `${entidad}?$select=DocEntry&$orderby=${encodeURIComponent('DocEntry desc')}&$top=1`
    );
    return { docs: [], cursor: Number(filas[0]?.DocEntry) || 0 };
  }
  /** @type {any[]} */
  const docs = [];
  let ultimo = cursor;
  for (let i = 0; i < MAX_PAGINAS; i++) {
    const filas = await listar(
      session,
      deps,
      `${entidad}?$filter=${encodeURIComponent(`DocEntry gt ${ultimo}`)}` +
        `&$select=${encodeURIComponent(campos)}&$orderby=DocEntry&$top=${PAGINA}`
    );
    for (const f of filas) {
      docs.push(f);
      ultimo = Math.max(ultimo, Number(f.DocEntry) || 0);
    }
    if (filas.length < PAGINA) break;
  }
  return { docs, cursor: ultimo };
}

/** @param {FastSyncDeps} deps @param {any[]} ordenes @param {string} ahora */
async function vincularOrdenes(deps, ordenes, ahora) {
  const log = deps.log || (() => {});
  /** @type {Map<number, {docEntry: number, docNum: number | null, baseLines: number[]}>} */
  const porOferta = new Map();
  for (const o of ordenes) {
    if (String(o.Cancelled) === 'tYES') continue;
    for (const l of Array.isArray(o.DocumentLines) ? o.DocumentLines : []) {
      const oferta = Number(l?.BaseEntry);
      if (Number(l?.BaseType) !== 23 || !(oferta > 0)) continue;
      // Vienen en orden: si una oferta tiene dos órdenes queda la más nueva,
      // igual que en syncSapOrders.
      const docEntry = Number(o.DocEntry);
      const previa = porOferta.get(oferta);
      const baseLines = previa?.docEntry === docEntry ? previa.baseLines : [];
      baseLines.push(Number(l.BaseLine));
      porOferta.set(oferta, { docEntry, docNum: Number(o.DocNum) || null, baseLines });
    }
  }
  if (!porOferta.size) return 0;
  const pedidos = await findPedidosBySqDocEntry(deps, [...porOferta.keys()]);
  let total = 0;
  for (const [oferta, ids] of pedidos) {
    if (ids.length !== 1) {
      log('[planner-fast] oferta en más de un pedido', { oferta, pedidos: ids.length });
      continue;
    }
    try {
      const candidato = {
        id: ids[0],
        sqDocEntry: oferta,
        alreadyClosed: true,
        soloSiFalta: true,
      };
      const r = await persistLinkedOrder(deps, candidato, porOferta.get(oferta), ahora);
      if (r.status === 'linked' || r.status === 'repaired') total++;
    } catch (e) {
      log('[planner-fast] orden sin aplicar', { pedidoId: ids[0], err: String(e) });
    }
  }
  return total;
}

/** @param {FastSyncDeps} deps @param {number[]} facturas */
async function pedidosConFacturas(deps, facturas) {
  /** @type {Map<string, {id: string, data: any}>} */
  const out = new Map();
  for (let i = 0; i < facturas.length; i += 30) {
    const snap = await deps.fbDb
      .collection('pedidos')
      .where('sapLinkage.appliedInvoiceDocEntries', 'array-contains-any', facturas.slice(i, i + 30))
      .get();
    snap.forEach((/** @type {any} */ d) => {
      const data = d.data() || {};
      if (participaDeCobros(data)) out.set(d.id, { id: d.id, data });
    });
  }
  return [...out.values()];
}

/** @param {any[]} pagos @returns {number[]} */
function facturasDe(pagos) {
  return pagos
    .flatMap((p) => (Array.isArray(p.PaymentInvoices) ? p.PaymentInvoices : []))
    .filter((l) => l?.InvoiceType === 'it_Invoice' && Number(l.DocEntry) > 0)
    .map((l) => Number(l.DocEntry));
}

/**
 * Facturado y cobrado de los pedidos que tocan esas facturas.
 * @param {any} session
 * @param {FastSyncDeps} deps
 * @param {Set<number>} tocadas
 */
async function actualizarImportes(session, deps, tocadas) {
  const log = deps.log || (() => {});
  if (!tocadas.size) return 0;
  const pedidos = await pedidosConFacturas(deps, [...tocadas]);
  if (!pedidos.length) return 0;
  // El cobro de un pedido suma todas sus facturas, y una factura compartida se
  // reparte entre todos sus pedidos: hacen falta los dos conjuntos completos.
  const facturas = [
    ...new Set(pedidos.flatMap((p) => p.data.sapLinkage.appliedInvoiceDocEntries.map(Number))),
  ];
  const reparto = armarReparto(await pedidosConFacturas(deps, facturas));
  const datos = await leerImportes(session, deps, facturas);
  let total = 0;
  for (const { id, data } of pedidos) {
    if (cobroTerminado(data)) continue;
    try {
      const r = await applyPaymentUpdate(deps, id, data, datos, reparto);
      if (r.updated) total++;
    } catch (e) {
      log('[planner-fast] cobro sin aplicar', { pedidoId: id, err: String(e) });
    }
  }
  return total;
}

/**
 * @param {FastSyncDeps} deps
 * @returns {Promise<{ordenes: number, sugeridas: number, facturas: any, cobros: number, errores: string[], enEspera?: boolean}>}
 */
export async function plannerFastSync(deps) {
  const ahora = (deps.now || (() => new Date()))();
  const ref = deps.fbDb.doc(ESTADO);
  const estado = (await ref.get()).data() || {};
  /** @type {{ordenes: number, sugeridas: number, facturas: any, cobros: number, errores: string[], enEspera?: boolean}} */
  const r = { ordenes: 0, sugeridas: 0, facturas: null, cobros: 0, errores: [] };
  if (ahora.getTime() < (Number(estado.esperarHasta) || 0)) return { ...r, enEspera: true };

  // Mejora de velocidad 4: con deps.sesion se reusa una sesión guardada en vez
  // de Login + Logout en cada vuelta (sap-sesion-reusada.js).
  const reusada = deps.sesion;
  const tomar = reusada ? () => reusada.tomar(deps) : () => sapLogin(deps);
  let session;
  try {
    session = await tomar();
  } catch (e) {
    // Insistir cada minuto con un ingreso rechazado podría bloquear el usuario de SAP.
    await ref.set({ esperarHasta: ahora.getTime() + ESPERA_INGRESO_MS }, { merge: true });
    r.errores.push(String(e));
    return r;
  }

  /** @type {Record<string, number>} */
  const cambios = {};
  try {
    try {
      const n = await documentosNuevos(
        session,
        deps,
        'Orders',
        CAMPOS_ORDEN,
        estado.lastOrderDocEntry
      );
      r.ordenes = await vincularOrdenes(deps, n.docs, ahora.toISOString());
      if (n.cursor !== estado.lastOrderDocEntry) cambios.lastOrderDocEntry = n.cursor;
      if (estado.lastOrderDocEntry !== undefined) {
        // Cursor propio: si una sugerencia falla se reintenta, porque la
        // revisión completa no las recupera.
        const desde =
          estado.sugeridasHasta ?? Math.max(0, estado.lastOrderDocEntry - ORDENES_PREVIAS);
        const s =
          desde >= estado.lastOrderDocEntry
            ? n
            : await documentosNuevos(session, deps, 'Orders', CAMPOS_ORDEN, desde);
        r.sugeridas = await sugerirOrdenes(deps, s.docs, ahora);
        const alDia = s.docs.length < PAGINA * MAX_PAGINAS;
        const hasta = alDia ? Math.max(s.cursor, n.cursor) : s.cursor;
        if (hasta !== estado.sugeridasHasta) cambios.sugeridasHasta = hasta;
      }
    } catch (e) {
      r.errores.push(String(e));
    }

    // Ya es incremental y no duplica; las pendientes de releer quedan para la
    // revisión completa.
    r.facturas = await syncSapInvoices({ ...deps, session, omitirRelectura: true });
    r.errores.push(...r.facturas.errors);

    // Una factura recién aplicada también necesita su importe.
    const tocadas = new Set(
      r.facturas.matches.map((/** @type {any} */ m) => Number(m.invoiceDocEntry))
    );
    let ultimoCobro = estado.lastPaymentDocEntry;
    if (ahora.getTime() >= (Number(estado.cobrosDesde) || 0)) {
      try {
        const n = await documentosNuevos(
          session,
          deps,
          'IncomingPayments',
          'DocEntry,PaymentInvoices',
          estado.lastPaymentDocEntry
        );
        for (const f of facturasDe(n.docs)) tocadas.add(f);
        ultimoCobro = n.cursor;
      } catch (e) {
        cambios.cobrosDesde = ahora.getTime() + ESPERA_COBROS_MS;
        r.errores.push(String(e));
      }
    }
    try {
      r.cobros = await actualizarImportes(session, deps, tocadas);
      if (ultimoCobro !== estado.lastPaymentDocEntry) cambios.lastPaymentDocEntry = ultimoCobro;
    } catch (e) {
      r.errores.push(String(e)); // el cursor no avanza: se reintenta
    }
  } finally {
    if (reusada) await reusada.devolver(session, r.errores.length === 0, deps);
    else await sapLogout(session, deps);
  }
  if (Object.keys(cambios).length) await ref.set(cambios, { merge: true });
  return r;
}
