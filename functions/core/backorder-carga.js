// @ts-check
/**
 * Validar backorder al cargar: cálculo puro (sin Firestore, sin efectos).
 *
 * Por SKU: P backorder en pedidos, W demanda nueva que ya espera en la orden
 * abierta, X=P+W, Y pide ahora, E entregar ahora, Q dejar en backorder.
 *
 *   T  = Q + E                 0 <= T <= X+Y, 0 <= E <= min(libre, X+Y)
 *   P' = min(P, T)             se quitan P-P' de los pedidos
 *   N  = T - P'                demanda nueva que lleva la orden
 *   renglón de la orden = max(E, N)
 *
 * Espejo byte a byte en functions/core/backorder-carga.js (§57).
 */

/**
 * @typedef {{ v: number, e: number, n: number, q: number, qty: number, requestId: string }} Marca
 * @typedef {{ pedidoId: string, orderNumber: any, fecha: string|null, qty: number }} Origen
 * @typedef {{
 *   sku: string, desc: string, p: number, w: number, x: number, y: number,
 *   libre: number, eInicial: number, asignadas: number, posibleDuplicado: boolean,
 *   origenes: Origen[]
 * }} Fila
 */

const MOTIVO_AJUSTE = 'ajuste-backorder-carga';

/**
 * @param {unknown} v
 * @returns {string}
 */
export function normSku(v) {
  return String(v == null ? '' : v)
    .trim()
    .toUpperCase();
}

/**
 * @param {any} v
 * @returns {number}
 */
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Milisegundos de createdAt (ISO, Timestamp con toMillis, número). Sin dato: 0.
 * @param {any} ts
 * @returns {number}
 */
function toMillis(ts) {
  if (!ts) return 0;
  if (typeof ts === 'number') return ts;
  if (typeof ts === 'string') {
    const n = Date.parse(ts);
    return Number.isFinite(n) ? n : 0;
  }
  if (typeof ts.toMillis === 'function') return num(ts.toMillis());
  return 0;
}

/**
 * @param {any} line
 * @returns {string}
 */
export function skuDe(line) {
  return normSku(line?.code || line?.sku);
}

/**
 * @param {any} line
 * @returns {number}
 */
export function abiertas(line) {
  return line?.qtyOpen == null ? num(line?.qty) : num(line.qtyOpen);
}

/**
 * Cantidad suelta de un renglón en espera: qty menos lo asignado.
 * @param {any} item
 * @returns {number}
 */
export function sueltasDe(item) {
  const refs = Array.isArray(item?.asigRefs) ? item.asigRefs : [];
  const asignadas = refs.reduce(
    (/** @type {number} */ s, /** @type {any} */ r) => s + num(r?.qtyAsignada),
    0
  );
  return Math.max(0, num(item?.qty) - asignadas);
}

/**
 * La marca vale solo si la cantidad suelta no cambió desde que se guardó.
 * @param {any} item
 * @returns {Marca|null}
 */
export function marcaVigente(item) {
  const m = item?.boCarga;
  if (!m || m.v !== 1) return null;
  return num(m.qty) === sueltasDe(item) ? m : null;
}

/**
 * @param {any[]} pedidos
 * @returns {any[]} abiertos, del más nuevo al más viejo (sin fecha = más viejo)
 */
function nuevosPrimero(pedidos) {
  return pedidos
    .map((p, i) => ({ p, i, t: toMillis(p?.createdAt) }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .map((o) => o.p);
}

/**
 * @param {{ pedidos: any[], espera: any[], nuevas: {sku:string, desc?:string, qty:number, asignadas?:number}[],
 *   libre: Record<string, number>, excluirPedidoId?: string }} a
 * @returns {{ repetidos: Fila[], otros: Fila[] }}
 */
export function calcularFilas({ pedidos, espera, nuevas, libre, excluirPedidoId }) {
  /** @type {Map<string, Fila>} */
  const filas = new Map();
  /** @param {string} sku @returns {Fila} */
  const fila = (sku) => {
    let f = filas.get(sku);
    if (!f) {
      f = {
        sku,
        desc: '',
        p: 0,
        w: 0,
        x: 0,
        y: 0,
        libre: 0,
        eInicial: 0,
        asignadas: 0,
        posibleDuplicado: false,
        origenes: [],
      };
      filas.set(sku, f);
    }
    return f;
  };
  const libreNorm = new Map(Object.entries(libre || {}).map(([k, v]) => [normSku(k), num(v)]));

  for (const n of nuevas || []) {
    const sku = normSku(n.sku);
    if (!sku) continue;
    const f = fila(sku);
    f.desc = f.desc || String(n.desc || '');
    f.y += Math.max(0, num(n.qty) - num(n.asignadas));
  }

  for (const ped of nuevosPrimero(pedidos || [])) {
    if (!ped || ped.closedAt || (excluirPedidoId && ped.id === excluirPedidoId)) continue;
    /** @type {Map<string, Origen>} */
    const porSku = new Map();
    for (const line of Array.isArray(ped.lines) ? ped.lines : []) {
      const sku = skuDe(line);
      if (!sku) continue;
      if (line.state === 'ASIG') {
        fila(sku).asignadas += abiertas(line);
        continue;
      }
      if (line.state !== 'BO') continue;
      const q = abiertas(line);
      if (q <= 0) continue;
      const f = fila(sku);
      f.p += q;
      f.desc = f.desc || String(line.desc || line.description || '');
      let o = porSku.get(sku);
      if (!o) {
        const t = toMillis(ped.createdAt);
        o = {
          pedidoId: ped.id,
          orderNumber: ped.orderNumber ?? null,
          fecha: t ? new Date(t).toISOString() : null,
          qty: 0,
        };
        porSku.set(sku, o);
        f.origenes.push(o);
      }
      o.qty += q;
    }
  }

  for (const item of espera || []) {
    const sku = skuDe(item);
    if (!sku) continue;
    const f = fila(sku);
    const m = marcaVigente(item);
    f.w += m ? num(m.n) : sueltasDe(item);
    if (m) f.eInicial += num(m.e);
    f.desc = f.desc || String(item.desc || item.description || '');
  }

  /** @type {Fila[]} */
  const repetidos = [];
  /** @type {Fila[]} */
  const otros = [];
  for (const f of filas.values()) {
    f.x = f.p + f.w;
    f.libre = libreNorm.get(f.sku) ?? 0;
    f.posibleDuplicado = f.y > 0 && f.origenes.some((o) => o.qty === f.y);
    if (f.x <= 0) continue;
    (f.y > 0 ? repetidos : otros).push(f);
  }
  return { repetidos, otros };
}

/**
 * @param {{ p: number, w: number, y: number, e: unknown, q: unknown, libre: number, puedeBajar: boolean }} a
 * @returns {{ ok: true, n: number, qtyRenglon: number, quitarDePedidos: number }
 *   | { ok: false, motivo: 'NUMERO'|'MAXIMO'|'STOCK'|'SIN_PERMISO' }}
 */
export function resolver({ p, w, y, e, q, libre, puedeBajar }) {
  const entero = (/** @type {unknown} */ v) =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0;
  if (!entero(e) || !entero(q)) return { ok: false, motivo: 'NUMERO' };
  const E = /** @type {number} */ (e);
  const t = /** @type {number} */ (q) + E;
  const x = p + w;
  if (t > x + y || E > x + y) return { ok: false, motivo: 'MAXIMO' };
  if (E > libre) return { ok: false, motivo: 'STOCK' };
  if (!puedeBajar && t < x) return { ok: false, motivo: 'SIN_PERMISO' };
  const pNuevo = Math.min(p, t);
  const n = t - pNuevo;
  return { ok: true, n, qtyRenglon: Math.max(E, n), quitarDePedidos: p - pNuevo };
}

/**
 * Baja `quitar` unidades de backorder del SKU: primero el pedido más nuevo.
 * No muta la entrada; devuelve solo los pedidos que cambian.
 * @param {any[]} pedidos
 * @param {string} sku
 * @param {number} quitar
 * @param {{ at: string, by: string, requestId: string }} meta
 * @returns {Map<string, any[]>}
 */
export function bajarLineas(pedidos, sku, quitar, meta) {
  const objetivo = normSku(sku);
  let resto = quitar;
  /** @type {Map<string, any[]>} */
  const cambios = new Map();
  for (const ped of nuevosPrimero((pedidos || []).filter((p) => p && !p.closedAt))) {
    if (resto <= 0) break;
    const lines = Array.isArray(ped.lines) ? ped.lines : [];
    /** @type {any[]|null} */
    let nuevas = null;
    for (let i = lines.length - 1; i >= 0 && resto > 0; i--) {
      const l = lines[i];
      if (l?.state !== 'BO' || skuDe(l) !== objetivo) continue;
      const abierta = abiertas(l);
      const r = Math.min(abierta, resto);
      if (r <= 0) continue;
      resto -= r;
      /** @type {any[]} */
      const copia = nuevas || lines.slice();
      nuevas = copia;
      const qtyOpen = abierta - r;
      copia[i] = {
        ...l,
        qtyOpen,
        qtyCancelled: num(l.qtyCancelled) + r,
        ajusteBoCargaId: meta.requestId,
        ...(qtyOpen === 0 && {
          state: 'cancelled',
          cancelledAt: meta.at,
          cancelledBy: meta.by,
          cancelReason: MOTIVO_AJUSTE,
        }),
      };
    }
    if (nuevas) cambios.set(ped.id, nuevas);
  }
  return cambios;
}

/**
 * Al confirmar d unidades con demanda nueva n: lo nuevo se consume primero.
 * @param {{ d: number, n: number }} a
 * @returns {{ boNuevo: number, descontarViejo: number }}
 */
export function repartirEntrega({ d, n }) {
  return { boNuevo: Math.max(0, n - d), descontarViejo: Math.max(0, d - n) };
}
