// @ts-check
/**
 * Validar backorder al cargar: lecturas, permisos y registro del servidor.
 *
 * Capa de I/O sobre el cálculo puro (backorder-carga.js). Las lecturas reciben
 * `tx` para correr dentro de la transacción de quien las llama (todas las
 * lecturas antes que las escrituras).
 */
import { abiertas, bajarLineas, normSku, resolver, skuDe } from './backorder-carga.js';
import { PACHI_UIDS } from './caller-role-gate.js';
import { evaluatePedidoScopeInterno } from './interno-scope.js';
import { resolveClientVendorServerSide } from './resolve-client-vendor-core.js';
import { whsDeSku } from './stock-sku-lookup.js';

/** @typedef {import('./backorder-carga.js').Fila} Fila */

const MODOS = new Set(['apagado', 'pantalla', 'exigir']);

/**
 * Copia sin undefined en ningún nivel: Firestore rechaza la escritura si hay
 * uno. Fechas, Timestamps y referencias pasan tal cual.
 * @param {any} v
 * @returns {any}
 */
export function sinUndefined(v) {
  if (Array.isArray(v)) return v.filter((x) => x !== undefined).map(sinUndefined);
  if (!v || typeof v !== 'object' || Object.getPrototypeOf(v) !== Object.prototype) return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([, x]) => x !== undefined)
      .map(([k, x]) => [k, sinUndefined(x)])
  );
}

/**
 * Interruptor `app_config/backorder_carga.modo`. Ausente, inválido o con error
 * de lectura: apagado.
 * @param {any} fbDb
 * @returns {Promise<'apagado'|'pantalla'|'exigir'>}
 */
export async function leerModo(fbDb) {
  try {
    const snap = await fbDb.collection('app_config').doc('backorder_carga').get();
    const modo = snap?.exists ? snap.data()?.modo : null;
    return MODOS.has(modo) ? modo : 'apagado';
  } catch {
    return 'apagado';
  }
}

/**
 * Pedidos abiertos (sin closedAt) del cliente, con `id` y `ref`.
 * @param {any} tx
 * @param {any} fbDb
 * @param {unknown} cardCode
 * @returns {Promise<any[]>}
 */
export async function leerPedidosCliente(tx, fbDb, cardCode) {
  const card = String(cardCode == null ? '' : cardCode).trim();
  if (!card) return [];
  const snap = await tx.get(fbDb.collection('pedidos').where('clientCardCode', '==', card));
  return snap.docs
    .map((/** @type {any} */ d) => ({ ...d.data(), id: d.id, ref: d.ref }))
    .filter((/** @type {any} */ p) => !p.closedAt);
}

/**
 * Libre por SKU: depósito 11 de la foto de stock menos lo asignado en la app,
 * mínimo 0. Las claves del resultado son SKU normalizados.
 * @param {any} tx
 * @param {any} fbDb
 * @param {string[]} skus
 * @returns {Promise<Record<string, number>>}
 */
export async function leerLibre(tx, fbDb, skus) {
  const lista = [...new Set((skus || []).map(normSku).filter(Boolean))];
  /** @type {Record<string, number>} */
  const out = {};
  if (!lista.length) return out;
  const col = fbDb.collection('app_config');
  const [stockSnap, appSnap] = await Promise.all([
    tx.get(col.doc('stock_snapshot')),
    tx.get(col.doc('stock_snapshot_app')),
  ]);
  /** @type {any} */
  let breakdown = stockSnap?.exists ? stockSnap.data()?.warehouseBreakdown : null;
  if (typeof breakdown === 'string') {
    try {
      breakdown = JSON.parse(breakdown);
    } catch {
      breakdown = null;
    }
  }
  const asigRaw = (appSnap?.exists && appSnap.data()?.asigBySkuApp) || {};
  /** @type {Map<string, number>} */
  const asig = new Map();
  for (const [k, v] of Object.entries(asigRaw)) {
    asig.set(normSku(k), (asig.get(normSku(k)) ?? 0) + (Number(v) || 0));
  }
  for (const sku of lista) {
    const fisico = Number(whsDeSku(breakdown, sku)?.['11']) || 0;
    out[sku] = Math.max(0, fisico - (asig.get(sku) ?? 0));
  }
  return out;
}

/**
 * ¿Puede bajar backorder? `pedidos` son los que tienen el SKU en backorder y
 * `esperas` las órdenes en espera abiertas con unidades sueltas de ese SKU.
 * @param {{ auth: { uid: string, role: string }, pedidos: any[], esperas?: any[],
 *   getRoleDoc: (uid: string) => Promise<any> }} a
 * @returns {Promise<boolean>}
 */
export async function puedeBajar({ auth, pedidos, esperas = [], getRoleDoc }) {
  const { uid, role } = auth;
  if (typeof uid !== 'string' || !uid.trim() || PACHI_UIDS.includes(uid)) return false;
  if (role === 'admin' || role === 'gerente') return true;
  if (role === 'vendedor') {
    return [...pedidos, ...esperas].every((d) => d?.assignedVendorUid === uid);
  }
  if (role === 'interno') {
    for (const pedido of pedidos) {
      const r = await evaluatePedidoScopeInterno({ callerUid: uid, pedido, getRoleDoc });
      if (!r.ok) return false;
    }
    return true;
  }
  return false;
}

/**
 * ¿El cliente es de otro vendedor? Vale el vendedor que resuelve el servidor por
 * el código del cliente, nunca lo que manda el navegador. Si el master no lo
 * tiene, es suyo solo si lo son todos sus pedidos y órdenes en espera. Admin,
 * gerente e interno tienen sus propios controles.
 * @param {{ fbDb: any, auth: { uid: string, role: string }, cardCode: string, docs: any[] }} a
 * @returns {Promise<boolean>}
 */
export async function esClienteAjeno({ fbDb, auth, cardCode, docs }) {
  if (['admin', 'gerente', 'interno'].includes(auth.role)) return false;
  const { vendorUid } = await resolveClientVendorServerSide({ fbDb, cardCode });
  if (vendorUid) return vendorUid !== auth.uid;
  return !docs.every((d) => d?.assignedVendorUid === auth.uid);
}

/**
 * Lo que un rechazo le muestra al usuario. Nunca van ids ni números de pedido.
 * De un cliente ajeno, solo los repetidos de esta carga; apagado, nada.
 * @param {{ clientName: unknown, repetidos: Fila[], otros: Fila[],
 *   permisos: Record<string, boolean>, skus: string[], ajeno: boolean, modo: string }} a
 * @returns {Record<string, any>|null}
 */
export function datosDeRechazo({ clientName, repetidos, otros, permisos, skus, ajeno, modo }) {
  if (ajeno && modo === 'apagado') return null;
  /** @param {Fila[]} filas */
  const visibles = (filas) =>
    filas.map((f) => ({ ...f, origenes: f.origenes.map(({ fecha, qty }) => ({ fecha, qty })) }));
  const filas = { repetidos: visibles(repetidos), otros: ajeno ? [] : visibles(otros) };
  return {
    clientName: clientName || '',
    ...filas,
    puedeBajar: Object.fromEntries(
      [...filas.repetidos, ...filas.otros].map((f) => [f.sku, permisos[f.sku] === true])
    ),
    skus,
  };
}

/**
 * Valida las decisiones contra las filas del servidor. Precedencia de errores:
 * REQUIRED, STALE, INVALID; `skus` lista todos los del tipo informado.
 * @param {{
 *   filas: { repetidos: Fila[], otros: Fila[] },
 *   decisiones: { sku: string, e: unknown, q: unknown, xVisto: unknown }[],
 *   otros: { sku: string, q: unknown, xVisto: unknown }[],
 *   permisos: Record<string, boolean>
 * }} a
 * @returns {{ ok: true, resueltas: { repetidos: any[], otros: any[] } }
 *   | { ok: false, errorCode: 'BO_DECISION_REQUIRED'|'BO_DECISION_STALE'|'BO_DECISION_INVALID', skus: string[] }}
 */
export function validarDecisiones({ filas, decisiones, otros, permisos }) {
  /** @type {Set<string>} */
  const faltan = new Set();
  /** @type {Set<string>} */
  const vencidas = new Set();
  /** @type {Set<string>} */
  const invalidas = new Set();
  const permiso = new Map(Object.entries(permisos || {}).map(([k, v]) => [normSku(k), v === true]));

  /** @type {Map<string, any>} */
  const decPorSku = new Map();
  for (const d of decisiones || []) {
    const sku = normSku(d?.sku);
    if (decPorSku.has(sku)) invalidas.add(sku);
    else decPorSku.set(sku, d);
  }
  /** @type {Map<string, any>} */
  const otrosPorSku = new Map();
  for (const o of otros || []) {
    const sku = normSku(o?.sku);
    if (otrosPorSku.has(sku)) invalidas.add(sku);
    else otrosPorSku.set(sku, o);
  }

  const repetidos = new Map(filas.repetidos.map((f) => [normSku(f.sku), f]));
  const otrasFilas = new Map(filas.otros.map((f) => [normSku(f.sku), f]));
  for (const sku of decPorSku.keys()) if (!repetidos.has(sku)) vencidas.add(sku);
  for (const sku of otrosPorSku.keys()) if (!otrasFilas.has(sku)) vencidas.add(sku);

  /** @param {'NUMERO'|'MAXIMO'|'STOCK'|'SIN_PERMISO'} motivo */
  const claseDe = (motivo) => (motivo === 'STOCK' ? vencidas : invalidas);

  /** @type {any[]} */
  const resRepetidos = [];
  for (const [sku, f] of repetidos) {
    const d = decPorSku.get(sku);
    if (!d) {
      faltan.add(sku);
      continue;
    }
    if (d.xVisto !== f.x) {
      vencidas.add(sku);
      continue;
    }
    const r = resolver({
      p: f.p,
      w: f.w,
      y: f.y,
      e: d.e,
      q: d.q,
      libre: f.libre,
      puedeBajar: permiso.get(sku) === true,
    });
    if (!r.ok) {
      claseDe(r.motivo).add(sku);
      continue;
    }
    resRepetidos.push({
      sku: f.sku,
      x: f.x,
      y: f.y,
      e: d.e,
      q: d.q,
      n: r.n,
      qtyRenglon: r.qtyRenglon,
      quitarDePedidos: r.quitarDePedidos,
    });
  }

  /** @type {any[]} */
  const resOtros = [];
  for (const [sku, o] of otrosPorSku) {
    const f = otrasFilas.get(sku);
    if (!f) continue;
    if (o.xVisto !== f.x) {
      vencidas.add(sku);
      continue;
    }
    // y=0 y e=0: se quita primero de la espera y después de los pedidos
    const r = resolver({
      p: f.p,
      w: f.w,
      y: 0,
      e: 0,
      q: o.q,
      libre: f.libre,
      puedeBajar: permiso.get(sku) === true,
    });
    if (!r.ok) {
      claseDe(r.motivo).add(sku);
      continue;
    }
    if (o.q === f.x) continue; // no cambia nada
    resOtros.push({
      sku: f.sku,
      x: f.x,
      q: o.q,
      quitarDePedidos: r.quitarDePedidos,
      quitarDeEspera: f.w - r.n,
    });
  }

  if (faltan.size) return { ok: false, errorCode: 'BO_DECISION_REQUIRED', skus: [...faltan] };
  if (vencidas.size) return { ok: false, errorCode: 'BO_DECISION_STALE', skus: [...vencidas] };
  if (invalidas.size) return { ok: false, errorCode: 'BO_DECISION_INVALID', skus: [...invalidas] };
  return { ok: true, resueltas: { repetidos: resRepetidos, otros: resOtros } };
}

/**
 * Unidades abiertas en backorder de un SKU dentro de un pedido.
 * @param {any[]} lines
 * @param {string} sku normalizado
 * @returns {number}
 */
function boAbierto(lines, sku) {
  return (Array.isArray(lines) ? lines : []).reduce(
    (s, l) => (l?.state === 'BO' && skuDe(l) === sku ? s + abiertas(l) : s),
    0
  );
}

/**
 * Baja varios SKUs y junta el resultado por pedido, para escribir cada uno una
 * sola vez. No muta la entrada. Si no alcanza para algún SKU, no devuelve cambios.
 * @param {{ pedidos: any[], bajas: { sku: string, quitar: number }[],
 *   meta: { at: string, by: string, requestId: string } }} a
 * @returns {{ ok: true, porPedido: Map<string, { ref: any, lines: any[], historial: any[] }>,
 *     quitado: Record<string, { pedidoId: string, unidades: number }[]> }
 *   | { ok: false, skus: string[] }}
 */
export function aplicarBajas({ pedidos, bajas, meta }) {
  let actuales = pedidos || [];
  /** @type {Map<string, { ref: any, lines: any[], historial: any[] }>} */
  const porPedido = new Map();
  /** @type {Record<string, { pedidoId: string, unidades: number }[]>} */
  const quitado = {};
  /** @type {string[]} */
  const faltan = [];
  for (const { sku: crudo, quitar } of bajas || []) {
    if (!(quitar > 0)) continue;
    const sku = normSku(crudo);
    const cambios = bajarLineas(actuales, sku, quitar, meta);
    let resto = quitar;
    for (const [pedidoId, lines] of cambios) {
      const ped = actuales.find((p) => p.id === pedidoId);
      const baselineBefore = boAbierto(ped.lines, sku);
      const newQty = boAbierto(lines, sku);
      const unidades = baselineBefore - newQty;
      resto -= unidades;
      quitado[sku] = [...(quitado[sku] || []), { pedidoId, unidades }];
      const previo =
        porPedido.get(pedidoId)?.historial ??
        (Array.isArray(ped.repartoHistory) ? ped.repartoHistory : []);
      const entrada = { sku, delta: -unidades, baselineBefore, newQty, type: 'bo-carga', ...meta };
      porPedido.set(pedidoId, { ref: ped.ref, lines, historial: [...previo, entrada] });
    }
    if (resto !== 0) faltan.push(sku);
    actuales = actuales.map((p) => (cambios.has(p.id) ? { ...p, lines: cambios.get(p.id) } : p));
  }
  return faltan.length ? { ok: false, skus: faltan } : { ok: true, porPedido, quitado };
}

/**
 * Campos que lee el panel de auditoría, para sumar a un registro.
 * @param {{ action: string, entityType: string, orderNumber: unknown, userEmail: unknown,
 *   userRole: unknown, cardCode: unknown, productos: string[] }} a
 */
export function camposAuditoria({ orderNumber, userEmail, userRole, cardCode, productos, ...a }) {
  return {
    ...a,
    entityName: orderNumber ? `ORDEN ${orderNumber}` : '',
    userEmail: String(userEmail || ''),
    userRole: String(userRole || ''),
    details: { cliente: String(cardCode ?? '').trim(), productos },
  };
}

/** @param {{ sku: string, x: number, y: number, e: number, q: number }} c */
export const textoDeCambio = ({ sku, x, y, e, q }) =>
  `${sku}: tenía ${x}, pidió ${y}, entregar ahora ${e}, queda ${q}`;

/**
 * Documento de `operations_log` de un ajuste. Sin undefined; sin nombres ni
 * correos de clientes.
 * @param {{ userUid: string, cardCode: string, via?: string, requestId?: string, timestamp?: any,
 *   cambios: ({ sku: string, x: number, y: number, e: number, q: number, quitado?: {pedidoId: string, unidades: number}[] }|null|undefined)[] }} a
 * @returns {Record<string, any>}
 */
export function armarRegistro({ userUid, cardCode, via, requestId, timestamp, cambios }) {
  return sinUndefined({
    type: 'backorder_carga',
    userUid,
    cardCode: String(cardCode == null ? '' : cardCode).trim(),
    via,
    requestId,
    timestamp,
    cambios: (cambios || []).flatMap((/** @type {any} */ c) =>
      c?.sku
        ? [
            {
              sku: c.sku,
              x: c.x,
              y: c.y,
              e: c.e,
              q: c.q,
              quitado: (c.quitado || []).map((/** @type {any} */ u) => ({
                pedidoId: u.pedidoId,
                unidades: u.unidades,
              })),
            },
          ]
        : []
    ),
  });
}
