// @ts-check
/**
 * E3: recalcula backorderBySkuApp / asigBySkuApp / asigByClientSkuApp desde
 * pedidos-app (fuente app-source) en modo HYBRID.
 *
 * NO reemplaza `stock_snapshot.backorderBySku` (SAP-source, sigue vivo).
 * Escribe keys paralelos:
 *   - backorderBySkuApp[sku]      = sum qtyOpen lines state='BO' en pedidos abiertos
 *   - asigBySkuApp[sku]           = sum qtyOpen lines state='ASIG' en pedidos abiertos
 *   - asigByClientSkuApp[card::sku] = idem por cliente (para modal reciclado)
 *
 * MODOS (lee de app_config/sap_sync_state.mode, misma llave que E2):
 *   - 'shadow' (default): escribe a `app_config/stock_snapshot_shadow_v3`
 *   - 'active' (E5): escribe a `app_config/stock_snapshot` (keys *App)
 *
 * Dedup en read side (E4/E5): la UI mergea SAP-source y app-source usando
 * `transferidoSAP.docEntry` <-> SQ.DocEntry como key. Este modulo NO deduplica —
 * solo agrega desde app-source. La dedup es responsabilidad del render.
 *
 * Trigger: on-write pedidos/{id}. La CF extrae SKUs afectados (union de
 * before.lines + after.lines) y recalcula solo esos.
 *
 * Testeable con mocks de fbDb (Firestore).
 */

const SYNC_STATE_DOC = 'app_config/sap_sync_state';
// v551+ (2026-08-19) fix bug arquitectural: sync_sap_to_firestore.py (cron
// externo cada 30 min) hace SET full replace sobre `stock_snapshot` pisando
// cualquier campo que le agreguemos con merge:true. Solucion: en active mode
// escribimos a un doc SEPARADO `stock_snapshot_app` que nadie mas toca.
// La UI listenea ambos docs y hace el merge en lectura.
const SNAPSHOT_DOC_ACTIVE = 'app_config/stock_snapshot_app';
const SNAPSHOT_DOC_SHADOW = 'app_config/stock_snapshot_shadow_v3';
const OPEN_STATES = new Set(['BO', 'ASIG']);

// v976 (2026-09-17): reglas de expiracion portadas de
// `src/pure/stock-realmente-disponible.js`. MANTENER SINCRONIZADO — si cambia
// alla, cambiar aca tambien. Se copia inline porque la CF vive en functions/
// y no puede importar de src/ (build de Firebase Functions es aislado).
// Bug #2 (post v1126): TTL_DAYS en functions/core/asig-ttl-core.js tambien
// debe mantenerse igual a este valor — la CF TTL marca lineas 'expired'
// en el mismo boundary donde dejan de reservar stock.
//
// v1380 (2026-10-20, fix D2): bajado 15 -> 7 para alinear con src/pure/
// (v1198 2026-10-08) y eliminar drift. Decidido por Mariano explicito tras
// medir prod (153/153 ASIG vivas <= 7d, drift puramente teorico pero
// sistemico). Test anti-divergencia en tests/unit/audit/ttl-sync.test.js.
const RESERVA_TTL_DAYS = 7;
// v1388 (2026-10-21): mirror src/pure (CLAUDE.md §37 BO no vence a 7d / §38
// confirmed hard cap 60d).
const _BO_TTL_DAYS = 90;
const CONFIRMED_HARD_CAP_DAYS = 60;
// v8 §E1 (2026-11-17 Reparto dep 12): hard cap líneas enTransito ASIG.
const ASIG_TRANSITO_HARD_CAP_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Normaliza un valor a timestamp ms. Igual que en
 * src/pure/stock-realmente-disponible.js (MANTENER SINCRONIZADO).
 * Soporta null/undefined, number, Date, Firestore Timestamp (toMillis),
 * plain {seconds, nanoseconds?}, string ISO.
 * @param {any} value
 * @returns {number|null}
 */
function toMillisSafe(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === 'object') {
    if (typeof value.toMillis === 'function') {
      try {
        const t = value.toMillis();
        return typeof t === 'number' && Number.isFinite(t) ? t : null;
      } catch (_e) {
        return null;
      }
    }
    if (typeof value.seconds === 'number') {
      const nanos = typeof value.nanoseconds === 'number' ? value.nanoseconds : 0;
      return value.seconds * 1000 + nanos / 1e6;
    }
    return null;
  }
  if (typeof value === 'string') {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/**
 * Portado de src/pure/stock-realmente-disponible.js:lineReservesStock.
 * Retorna true si la linea reserva stock (segun state + edad + asigReserva).
 * @param {any} line
 * @param {number} nowMs
 * @param {any} pedido
 * @param {{log?: (type:string, payload:Record<string, unknown>) => void, pedidoId?: string, lineIndex?: number}} [opts]
 *   v8 §E2 FIX-A2 (mirror): callback opcional para diagnóstico cuando la rama
 *   `enTransito=true` hace fail-open por falta de fecha de referencia.
 * @returns {boolean}
 */
export function lineReservesStock(line, nowMs, pedido, opts) {
  if (!line) return false;
  const state = line.state;
  if (state === 'BO') {
    // v1392 (2026-10-21, CLAUDE.md §40 reemplaza §34): BO NO reserva stock.
    // Mirror src/pure. TTL §37 90d queda en el bucket backorderApp del
    // breakdown (cola + forecast), NO en reservas.
    return false;
  }
  if (state === 'confirmed') {
    if (line.asigReserva === false || line.asigReserva === 0) return false;
    if (pedido && pedido.transferidoSAP && pedido.transferidoSAP.orderDocEntry != null) {
      return false;
    }
    // v8 §E1 mirror: línea en tránsito dep 12 → ignora soft 7d, hard cap 60d.
    if (line.enTransito === true) {
      const refIso =
        line.confirmedAtTransito || (pedido && pedido.confirmedAt) || (pedido && pedido.createdAt);
      if (refIso) {
        const refMs = toMillisSafe(refIso);
        if (refMs !== null && (nowMs - refMs) / DAY_MS > CONFIRMED_HARD_CAP_DAYS) {
          return false;
        }
      } else if (opts && typeof opts.log === 'function') {
        // v8 §E2 FIX-A2 mirror: fail-open sin fecha → log diagnóstico.
        try {
          opts.log('transito_source_missing', {
            sku: String(line.code || ''),
            pedidoId: opts.pedidoId || (pedido && (pedido._fsId || pedido._id)) || null,
            lineIndex: typeof opts.lineIndex === 'number' ? opts.lineIndex : null,
            state: 'confirmed',
            hasAsigAt: Boolean(line.asigAt),
            hasAsigAtTransito: Boolean(line.asigAtTransito),
            hasConfirmedAtTransito: Boolean(line.confirmedAtTransito),
            hasPedidoConfirmedAt: Boolean(pedido && pedido.confirmedAt),
            hasCreatedAt: Boolean(pedido && pedido.createdAt),
          });
        } catch (_e) {
          /* log fail-open: no romper la fn */
        }
      }
      return true;
    }
    if (!pedido || !pedido.confirmedAt) return false;
    const confirmedAtMs = toMillisSafe(pedido.confirmedAt);
    if (confirmedAtMs === null) return false;
    const ageDays = (nowMs - confirmedAtMs) / DAY_MS;
    if (ageDays > RESERVA_TTL_DAYS) return false;
    if (ageDays > CONFIRMED_HARD_CAP_DAYS) return false;
    return true;
  }
  if (state === 'ASIG') {
    // v8 §E1 mirror: línea en tránsito → ignora soft 7d, hard cap 30d.
    if (line.enTransito === true) {
      const refIso = line.asigAtTransito || line.asigAt || (pedido && pedido.createdAt);
      if (refIso) {
        const refMs = toMillisSafe(refIso);
        if (refMs !== null && (nowMs - refMs) / DAY_MS > ASIG_TRANSITO_HARD_CAP_DAYS) {
          return false;
        }
      } else if (opts && typeof opts.log === 'function') {
        // v8 §E2 FIX-A2 mirror: fail-open sin fecha → log diagnóstico.
        try {
          opts.log('transito_source_missing', {
            sku: String(line.code || ''),
            pedidoId: opts.pedidoId || (pedido && (pedido._fsId || pedido._id)) || null,
            lineIndex: typeof opts.lineIndex === 'number' ? opts.lineIndex : null,
            state: 'ASIG',
            hasAsigAt: Boolean(line.asigAt),
            hasAsigAtTransito: Boolean(line.asigAtTransito),
            hasCreatedAt: Boolean(pedido && pedido.createdAt),
          });
        } catch (_e) {
          /* log fail-open: no romper la fn */
        }
      }
      return true;
    }
    if (line.asigAt) {
      const asigAtMs = toMillisSafe(line.asigAt);
      if (asigAtMs !== null && (nowMs - asigAtMs) / DAY_MS > RESERVA_TTL_DAYS) {
        return false;
      }
    }
    return true;
  }
  return false;
}

/**
 * v1391 (2026-10-21, CLAUDE.md §39) — Espejo de src/pure/stock-breakdown.js.
 * Mantener sincronizado via tests/unit/audit/stock-breakdown-sync.test.js.
 *
 * @param {string} sku
 * @param {{
 *   getStockFisico: (sku:string) => number,
 *   getStockTransito?: (sku:string) => number,
 *   pedidos: Array<any>,
 *   waitlistEntries?: Array<any>,
 *   ingresosRepartoActivos?: Array<any>,
 *   sapBackorderSnapshot?: Object|null,
 *   snapshotAgregados?: boolean,
 *   getAsignadaBySku?: (sku:string) => number,
 *   getConfirmadaBySku?: (sku:string) => number,
 * }} deps
 * @param {{now?: number}} [opts]
 */
export function getStockBreakdown(sku, deps, opts) {
  const now = opts && typeof opts.now === 'number' ? opts.now : Date.now();
  const skuUp = String(sku || '').toUpperCase();
  const fisicoDep11 = skuUp ? Number(deps.getStockFisico(skuUp)) || 0 : 0;
  const transitoDep12 =
    skuUp && typeof deps.getStockTransito === 'function'
      ? Number(deps.getStockTransito(skuUp)) || 0
      : 0;

  const buckets = {
    BO: new Map(),
    confirmed: new Map(),
    ASIG: new Map(),
  };
  // v1400 §40.8: buckets stale eliminados — demandaSapSinCubrir removido del shape.

  /**
   * @param {Map<string, any>} map
   * @param {string|undefined} cardCode
   * @param {string|undefined} clientName
   * @param {number} qty
   * @param {string} pedidoId
   * @param {number} lineIndex
   */
  const _push = (map, cardCode, clientName, qty, pedidoId, lineIndex) => {
    const key = String(cardCode || clientName || '(sin cliente)').trim() || '(sin cliente)';
    const existing = map.get(key);
    if (existing) {
      existing.qty += qty;
      if (!Array.isArray(existing.origins)) existing.origins = [];
      existing.origins.push({ pedidoId, lineIndex, qty });
    } else {
      map.set(key, {
        cardCode: String(cardCode || ''),
        clientName: String(clientName || ''),
        qty,
        origins: [{ pedidoId, lineIndex, qty }],
      });
    }
  };

  // v1395 §40.3 mirror: raw ASIG + confirmed para FIFO.
  // v8 §E1 mirror: incluye enTransito + buckets tránsito separados.
  /** @type {Array<{pedidoId:string, lineIndex:number, cardCode:string, clientName:string, asigAt:string|null, qtyNominal:number, enTransito:boolean}>} */
  const asigRaw = [];
  /** @type {Array<{confirmedAt:string|null, qtyNominal:number, enTransito:boolean}>} */
  const confirmedRaw = [];
  let asigTotalTransito = 0;
  let confTotalTransito = 0;

  const pedidos = Array.isArray(deps.pedidos) ? deps.pedidos : [];
  for (const p of pedidos) {
    if (!p || p.closedAt) continue;
    const lines = Array.isArray(p.lines) ? p.lines : [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l || !l.code) continue;
      if (String(l.code).toUpperCase() !== skuUp) continue;
      const qo = Number(l.qtyOpen) || 0;
      if (qo <= 0) continue;
      const st = l.state;
      if (st === 'BO' || st === 'confirmed' || st === 'ASIG') {
        // v1392 §40 mirror: BO al bucket por TTL 90d (cola+forecast), no reserva.
        let incluir = false;
        if (st === 'BO') {
          if (p.createdAt) {
            const createdMs = typeof p.createdAt === 'string' ? Date.parse(p.createdAt) : null;
            if (createdMs !== null && (now - createdMs) / DAY_MS <= 90) {
              incluir = true;
            } else if (createdMs === null) {
              incluir = true;
            }
          } else {
            incluir = true;
          }
        } else {
          incluir = lineReservesStock(l, now, p);
        }
        if (incluir) {
          const _map = /** @type {Map<string, any>} */ (
            buckets[/** @type {'BO'|'confirmed'|'ASIG'} */ (st)]
          );
          _push(_map, p.clientCardCode, p.clientName, qo, p._fsId || p.id || '', i);
          // v8 §E1 mirror: separar líneas tránsito.
          const _enTransito = l.enTransito === true;
          if (st === 'ASIG') {
            if (_enTransito) {
              asigTotalTransito += qo;
            } else {
              asigRaw.push({
                pedidoId: String(p._fsId || p.id || ''),
                lineIndex: i,
                cardCode: String(p.clientCardCode || ''),
                clientName: String(p.clientName || ''),
                asigAt: l.asigAt || null,
                qtyNominal: qo,
                enTransito: false,
              });
            }
          } else if (st === 'confirmed') {
            if (_enTransito) {
              confTotalTransito += qo;
            } else {
              confirmedRaw.push({
                confirmedAt: p.confirmedAt || null,
                qtyNominal: qo,
                enTransito: false,
              });
            }
          }
        }
      }
    }
  }

  /** @param {Map<string, any>} map */
  const _toBucket = (map) => {
    const porCliente = Array.from(map.values()).sort((a, b) => b.qty - a.qty);
    const total = porCliente.reduce((s, c) => s + c.qty, 0);
    return { total, porCliente };
  };

  // v1198+ revision_waitlist CPST (source='stock-asignado-batch') también reserva.
  const bucketWaitlist = new Map();
  const waitlist = Array.isArray(deps.waitlistEntries) ? deps.waitlistEntries : [];
  for (const w of waitlist) {
    if (!w || w.source !== 'stock-asignado-batch') continue;
    const items = Array.isArray(w.items) ? w.items : [];
    for (const it of items) {
      if (!it || !it.code) continue;
      if (String(it.code).toUpperCase() !== skuUp) continue;
      const qty = Number(it.qty) || 0;
      if (qty <= 0) continue;
      _push(bucketWaitlist, w.clientCardCode, w.clientName, qty, w._id || w._fsId || '', 0);
    }
  }

  const backorderApp = _toBucket(buckets.BO);
  const confirmadasBase = _toBucket(buckets.confirmed);
  const asignadasBase = _toBucket(buckets.ASIG);
  const waitlistCpst = _toBucket(bucketWaitlist);
  // v8 §E1 mirror: wrap confirmadas con sub-totales físico/tránsito.
  const confirmadasSinFacturar = {
    total: confirmadasBase.total,
    totalFisico: Math.max(0, confirmadasBase.total - confTotalTransito),
    totalTransito: confTotalTransito,
    porCliente: confirmadasBase.porCliente,
  };

  // v1395 §40.3 mirror: FIFO distribution.
  const _tsOrInf = (/** @type {string|null} */ iso) => {
    if (!iso) return Number.POSITIVE_INFINITY;
    const t = Date.parse(iso);
    return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
  };
  confirmedRaw.sort((a, b) => _tsOrInf(a.confirmedAt) - _tsOrInf(b.confirmedAt));
  let fisicoRestante = fisicoDep11;
  for (const c of confirmedRaw) {
    const take = Math.min(c.qtyNominal, Math.max(0, fisicoRestante));
    fisicoRestante -= take;
  }
  asigRaw.sort((a, b) => _tsOrInf(a.asigAt) - _tsOrInf(b.asigAt));
  // v1403 §40.11 (post-reconcile): el agregado per-linea (qtyEntregable,
  // sobreAsignada) se persiste en asigDetalle. Los totales del bucket
  // quedaron removidos del shape top-level en v1395+ (ver tests
  // asignadas-fifo.test.js _version=7). No se agregan asigTotalEntregable /
  // asigTotalSobre: cleanup biome noUnusedVariables (PR #1131 v1395 las
  // introdujo; nadie las consume post-loop), limpieza 2026-11-19 para
  // destrabar CI de PRs #1375, #1376, #1377.
  const asigDetalle = [];
  for (const a of asigRaw) {
    const entregable = Math.min(a.qtyNominal, Math.max(0, fisicoRestante));
    const sobre = a.qtyNominal - entregable;
    fisicoRestante -= entregable;
    asigDetalle.push({
      pedidoId: a.pedidoId,
      lineIndex: a.lineIndex,
      cardCode: a.cardCode,
      clientName: a.clientName,
      asigAt: a.asigAt,
      qtyNominal: a.qtyNominal,
      qtyEntregable: entregable,
      sobreAsignada: sobre,
    });
  }
  const asignadas = {
    total: asignadasBase.total,
    // v8 §E1 mirror: sub-totales físico/tránsito.
    totalFisico: Math.max(0, asignadasBase.total - asigTotalTransito),
    totalTransito: asigTotalTransito,
    porCliente: asignadasBase.porCliente,
    detalle: asigDetalle,
  };

  // v1392 §40 mirror: repartoAbierto informativo (NO reserva).
  let repartoAbierto = { qty: 0, repartoId: null, status: null };
  if (Array.isArray(deps.ingresosRepartoActivos)) {
    const match = deps.ingresosRepartoActivos.find(
      (r) => r && String(r.sku || '').toUpperCase() === skuUp
    );
    if (match) {
      const qtyIng = Number(match.qtyIngresada) || 0;
      const assignments = /** @type {any[]} */ (
        Array.isArray(match.assignments) ? match.assignments : []
      );
      /** @type {number} */
      let asignadoYa = 0;
      for (const a of assignments) asignadoYa += Number((a && a.qtyAsignada) || 0);
      repartoAbierto = {
        qty: Math.max(0, qtyIng - asignadoYa),
        repartoId: match._fsId || match.id || null,
        status: match.status || null,
      };
    }
  }

  // v1394 §40.2 mirror: cap por fisico.
  // v8 §E1 mirror: reservadasTotal excluye enTransito (reservan dep 12, no dep 11).
  //
  // §39 FIX v9 mirror (2026-11-24): Server mirror acepta el mismo opt-in
  // `snapshotAgregados` que el cliente (§57 byte-for-byte). El server
  // server-side NO pasa `snapshotAgregados=true` — su iterate sobre todos
  // los pedidos abiertos es la ground truth. El parámetro existe para
  // tests de simetría que invocan el mirror con shape de agregados.
  let _confFisicoFinal = confirmadasSinFacturar.totalFisico;
  let _asigFisicoFinal = asignadas.totalFisico;
  let _breakdownSource = 'iterate-pedidos-legacy';
  if (
    deps.snapshotAgregados === true &&
    typeof deps.getAsignadaBySku === 'function' &&
    typeof deps.getConfirmadaBySku === 'function'
  ) {
    const _a = Number(deps.getAsignadaBySku(skuUp)) || 0;
    const _c = Number(deps.getConfirmadaBySku(skuUp)) || 0;
    _asigFisicoFinal = _a;
    _confFisicoFinal = _c;
    _breakdownSource = 'snapshot-agregados-v9';
  }
  const reservasNominales = _confFisicoFinal + _asigFisicoFinal;
  const reservadasTotal = Math.min(reservasNominales, fisicoDep11);
  const libre = Math.max(0, fisicoDep11 - reservadasTotal);
  // v8 §E1 mirror: libreTransito paralelo contra dep 12.
  const reservasTransito = confirmadasSinFacturar.totalTransito + asignadas.totalTransito;
  const reservadasTransitoCap = Math.min(reservasTransito, transitoDep12);
  const libreTransito = Math.max(0, transitoDep12 - reservadasTransitoCap);

  /** @param {string} cardCode */
  const utilizablePara = (cardCode) => {
    if (!cardCode) return libre;
    const key = String(cardCode).trim();
    let reservasPropias = 0;
    // v1393 §40.1: waitlist no reserva (draft VDE). Solo ASIG + confirmed propios.
    for (const map of [buckets.confirmed, buckets.ASIG]) {
      const own = map.get(key);
      if (own) reservasPropias += own.qty;
    }
    return Math.min(fisicoDep11, libre + reservasPropias);
  };

  return {
    sku: skuUp,
    fisicoDep11,
    transitoDep12,
    libreTransito, // v8 §E1
    backorderApp,
    confirmadasSinFacturar,
    asignadas,
    waitlistCpst,
    repartoAbierto, // v1392 informativo
    reservadasTotal,
    libre,
    utilizablePara,
    pendienteReparto: { qty: repartoAbierto.qty, repartoId: repartoAbierto.repartoId },
    // §39 FIX v9 mirror: _version=9 cuando usamos agregados; 8 en modo legacy iterate.
    _version: _breakdownSource === 'snapshot-agregados-v9' ? 9 : 8,
  };
}

export const STOCK_LABELS_SERVER = Object.freeze({
  backorderApp: 'Back order (app)',
  confirmadasSinFacturar: 'Confirmadas sin facturar',
  asignadas: 'Asignadas',
  waitlistCpst: 'En lista de espera (CPST)',
  repartoAbierto: 'En reparto pendiente (no reserva)',
  reservadasTotal: 'Reservadas',
  fisicoDep11: 'Stock físico (dep 11)',
  transitoDep12: 'En tránsito (dep 12)',
  libre: 'Libre para la venta',
  libreTransito: 'Libre en tránsito',
  pendienteReparto: 'Pendientes de reparto',
});

/**
 * @typedef {Object} PedidoLine
 * @property {string} code
 * @property {number} qtyOpen
 * @property {'BO'|'ASIG'|'confirmed'|'invoiced'|'cancelled'|'recycled'|'legacy'} state
 * @property {any} [asigReserva] undefined | true | false (v957)
 * @property {any} [asigAt] ISO string cuando la linea paso a ASIG (v959)
 *
 * @typedef {Object} PedidoDoc
 * @property {string} clientCardCode
 * @property {PedidoLine[]} lines
 * @property {any} closedAt
 * @property {any} [transferidoSAP] Objeto con via/docNum/docEntry o null si aun no se envio a SAP.
 * @property {any} [createdAt] Timestamp/ISO cuando el VDE cargo el pedido (v969: expira BO).
 * @property {any} [confirmedAt] Timestamp/ISO cuando el pedido paso a confirmed (v963: expira confirmed).
 *
 * @typedef {Object} SnapshotDeps
 * @property {any} fbDb Firestore Admin instance.
 * @property {any} [FieldValue] Firestore FieldValue class (for FieldValue.delete()).
 * @property {(msg: string, extra?: Record<string, unknown>) => void} [log]
 */

/**
 * Extrae los SKUs afectados de un pedido (union of before/after lines).
 * Los SKUs con state='legacy' se ignoran (no cuentan en app-source hasta cutover).
 * @param {any} beforeData
 * @param {any} afterData
 * @returns {Set<string>}
 */
export function extractAffectedSkus(beforeData, afterData) {
  const skus = new Set();
  const collect = (/** @type {any} */ data) => {
    if (!data || !Array.isArray(data.lines)) return;
    for (const l of data.lines) {
      if (!l || !l.code) continue;
      // Solo contamos si el line tiene state relevante (BO/ASIG) o pudo haberlo cambiado.
      // Para seguridad: si state cambia, tanto before como after se cuentan como afectados.
      if (l.state === 'legacy') continue;
      skus.add(String(l.code).toUpperCase());
    }
  };
  collect(beforeData);
  collect(afterData);
  return skus;
}

/**
 * Lo único de un pedido que mueve reservas o backorder. Cubre lo que miran
 * `aggregateManySkus` y `collectAsignadasConfirmadasFromPedidos`: si una de las
 * dos empieza a usar otro campo, agregarlo acá.
 * @param {any} data
 */
function huellaReservas(data) {
  if (!data || data.closedAt) return '';
  const t = data.transferidoSAP;
  const fecha = (/** @type {any} */ v) => (v ? (toMillisSafe(v) ?? String(v)) : null);
  return JSON.stringify([
    data.closedAt === null,
    String(data.clientCardCode || '').trim(),
    !!t,
    t?.orderDocEntry != null,
    fecha(data.createdAt),
    fecha(data.confirmedAt),
    (Array.isArray(data.lines) ? data.lines : [])
      .filter((/** @type {any} */ l) => l?.code && Number(l.qtyOpen) > 0)
      .map((/** @type {any} */ l) => [
        String(l.code).trim().toUpperCase(),
        l.state,
        Number(l.qtyOpen),
        l.asigReserva === false || l.asigReserva === 0,
        l.enTransito === true,
        fecha(l.asigAt),
        fecha(l.asigAtTransito),
        fecha(l.confirmedAtTransito),
      ]),
  ]);
}

/**
 * Muchos guardados de un pedido (importes, cobros, observaciones) no tocan
 * reservas: recalcular obligaría a leer todos los pedidos abiertos para nada.
 * @param {any} beforeData
 * @param {any} afterData
 */
export function cambianReservas(beforeData, afterData) {
  return huellaReservas(beforeData) !== huellaReservas(afterData);
}

/**
 * Una reserva también vence por el paso del tiempo, sin que nadie guarde el
 * pedido. Pasada diaria sobre los SKUs con cantidades vigentes.
 * @param {SnapshotDeps} deps
 */
export async function recalcularVigentes(deps) {
  const activo = (await readSyncMode(deps)) === 'active';
  const snap = await deps.fbDb.doc(activo ? SNAPSHOT_DOC_ACTIVE : SNAPSHOT_DOC_SHADOW).get();
  const data = (snap.exists && snap.data()) || {};
  /** @type {Set<string>} */
  const skus = new Set();
  for (const mapa of [data.asigBySkuApp, data.backorderBySkuApp]) {
    for (const [sku, n] of Object.entries(mapa || {})) {
      // Firestore rechaza estos caracteres en un update: uno solo frenaría todo.
      if (Number(n) > 0 && !/[~*/[\]]/.test(sku)) skus.add(sku);
    }
  }
  return recalcSnapshotForSkus(deps, skus);
}

/**
 * Lee el modo actual del sync desde Firestore. Default 'shadow' si no existe.
 * @param {SnapshotDeps} deps
 * @returns {Promise<'shadow'|'active'>}
 */
export async function readSyncMode(deps) {
  const doc = await deps.fbDb.doc(SYNC_STATE_DOC).get();
  if (!doc.exists) return 'shadow';
  const data = doc.data() || {};
  return data.mode === 'active' ? 'active' : 'shadow';
}

/**
 * Suma qtyOpen por state para un SKU dado, iterando pedidos abiertos.
 * Retorna { bo, asig, asigByClient, boByClient }.
 * v567 (2026-08-20): agregado boByClient para poder mostrar en el modal
 * cliente qué SKUs tiene esperando reposición de stock (paralelo a la
 * seccion asig).
 * @param {PedidoDoc[]} pedidos
 * @param {string} sku
 * @param {number} [nowMs] v976: timestamp inyectable para tests. Default Date.now().
 */
export function aggregateForSku(pedidos, sku, nowMs) {
  let bo = 0;
  let asig = 0;
  const asigByClient = new Map();
  const boByClient = new Map();
  const skuUp = String(sku).toUpperCase();
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  for (const p of pedidos) {
    if (p.closedAt) continue; // pedido cerrado no cuenta
    // v578 (2026-08-21): solo pedidos procesados por auto-send cuentan.
    // Pedidos pendientes de envio a SAP (transferidoSAP=null) NO deben
    // generar backorder. Bug reportado por Mariano: CARNADAS LOBERIA sin
    // transferidoSAP aparecia en backorderByClientSkuApp.
    if (!p.transferidoSAP) continue;
    const lines = p.lines || [];
    for (const l of lines) {
      if (!l || !l.code) continue;
      if (String(l.code).toUpperCase() !== skuUp) continue;
      if (!OPEN_STATES.has(l.state)) continue;
      const q = Number(l.qtyOpen || 0);
      if (q <= 0) continue;
      // v976 (2026-09-17): aplicar lineReservesStock — no contar como
      // reserva a las ASIG vencidas (asigAt >15d), ASIG sin reserva
      // (asigReserva=false para clientes B/C), ni BO vencidos (createdAt >15d).
      // Bug reportado: STOCK_ASIG_APP contaba todo state='ASIG' sin filtrar
      // -> alert Master mostraba "reservado" > realidad, doble descuento vs
      // getStockRealmenteDisponible que si filtra.
      // v1392 §40: `lineReservesStock('BO')` ahora devuelve false. Para el
      // snapshot informativo (STOCK_BACKORDER_APP + backorderByClientSkuApp),
      // seguimos CONTANDO BO si está dentro de TTL §37 90d (cola + forecast).
      // ASIG mantiene el filtro completo de `lineReservesStock` (reserva real).
      const cc = String(p.clientCardCode || '').trim();
      if (l.state === 'BO') {
        // Filtro TTL §37 90d solo para el bucket informativo.
        if (p.createdAt) {
          const createdAtMs = toMillisSafe(p.createdAt);
          if (createdAtMs !== null && (now - createdAtMs) / DAY_MS > 90) continue;
        }
        bo += q;
        if (cc) boByClient.set(cc, (boByClient.get(cc) || 0) + q);
      } else if (l.state === 'ASIG') {
        if (!lineReservesStock(l, now, p)) continue;
        asig += q;
        if (cc) asigByClient.set(cc, (asigByClient.get(cc) || 0) + q);
      }
    }
  }
  return { bo, asig, asigByClient, boByClient };
}

/**
 * Query Firestore: pedidos WHERE closedAt == null. Proyecta SOLO los 6 campos
 * que consume aggregateForSku (fix OOM S-10 P0, 2026-11-26). Resto del doc
 * (netAmountArs, observaciones, discountSnapshot, assignedVendorUid, _backfill,
 * etc.) NO se carga en memoria → reduce heap ~50% por invocación.
 *
 * Precedente OOM: STACK_44 2026-11-26 — 31 OOM / 3 clusters / pico 535 MiB
 * sobre límite 512 MiB. Root cause: loadOpenPedidos cargaba ~475 docs completos
 * (~2-5 KB c/u) para cada trigger write + varias invocaciones concurrentes =
 * pico memoria excede el límite.
 *
 * Mariano decidió optimizar query, NO bump memoria (2026-11-26 11:22 ART).
 *
 * @param {SnapshotDeps} deps
 * @returns {Promise<PedidoDoc[]>}
 */
async function loadOpenPedidos(deps) {
  // .select(...) proyecta solo los campos listados en el response de Firestore.
  // Admin SDK soporta este método; filtra server-side antes de deserializar.
  // Los 6 campos que consume aggregateForSku:
  //   - closedAt (early-return guard)
  //   - transferidoSAP (early-return guard v578)
  //   - clientCardCode (agg por cliente)
  //   - lines (loop principal)
  //   - createdAt (lineReservesStock BO TTL §37)
  //   - confirmedAt (lineReservesStock confirmed TTL §38)
  const query = deps.fbDb.collection('pedidos').where('closedAt', '==', null);
  const projected =
    typeof query.select === 'function'
      ? query.select(
          'clientCardCode',
          'lines',
          'closedAt',
          'transferidoSAP',
          'createdAt',
          'confirmedAt'
        )
      : query;
  const snap = await projected.get();
  /** @type {PedidoDoc[]} */
  const out = [];
  snap.forEach((/** @type {any} */ doc) => {
    const data = doc.data() || {};
    out.push({
      clientCardCode: data.clientCardCode || '',
      lines: Array.isArray(data.lines) ? data.lines : [],
      closedAt: data.closedAt,
      transferidoSAP: data.transferidoSAP || null,
      // v976: createdAt/confirmedAt necesarios para lineReservesStock (v963/v969).
      createdAt: data.createdAt || null,
      confirmedAt: data.confirmedAt || null,
    });
  });
  return out;
}

/**
 * One-pass aggregate: itera `pedidos` UNA sola vez por los SKUs afectados en
 * vez de hacerlo K veces (una por SKU). Reduce CPU y memory pressure por GC
 * (fix OOM S-10 P0, 2026-11-26).
 *
 * Preserva byte-exacto el output de llamar `aggregateForSku` por cada SKU.
 * @param {PedidoDoc[]} pedidos
 * @param {Set<string>} affectedSkus
 * @param {number} [nowMs]
 * @returns {Map<string, {bo: number, asig: number, asigByClient: Map<string, number>, boByClient: Map<string, number>}>}
 */
function aggregateManySkus(pedidos, affectedSkus, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const perSku = new Map();
  // Normaliza las keys del set: upper-case una sola vez.
  const skuSet = new Set();
  for (const sku of affectedSkus) {
    const skuUp = String(sku).toUpperCase();
    skuSet.add(skuUp);
    perSku.set(skuUp, { bo: 0, asig: 0, asigByClient: new Map(), boByClient: new Map() });
  }
  for (const p of pedidos) {
    if (p.closedAt) continue;
    if (!p.transferidoSAP) continue;
    const lines = p.lines || [];
    const cc = String(p.clientCardCode || '').trim();
    for (const l of lines) {
      if (!l || !l.code) continue;
      const codeUp = String(l.code).toUpperCase();
      if (!skuSet.has(codeUp)) continue;
      if (!OPEN_STATES.has(l.state)) continue;
      const q = Number(l.qtyOpen || 0);
      if (q <= 0) continue;
      const agg = perSku.get(codeUp);
      if (l.state === 'BO') {
        if (p.createdAt) {
          const createdAtMs = toMillisSafe(p.createdAt);
          if (createdAtMs !== null && (now - createdAtMs) / DAY_MS > 90) continue;
        }
        agg.bo += q;
        if (cc) agg.boByClient.set(cc, (agg.boByClient.get(cc) || 0) + q);
      } else if (l.state === 'ASIG') {
        if (!lineReservesStock(l, now, p)) continue;
        agg.asig += q;
        if (cc) agg.asigByClient.set(cc, (agg.asigByClient.get(cc) || 0) + q);
      }
    }
  }
  // Devuelve claves originales (sin uppercase forzado) para que el caller
  // reciba el mismo shape que construía con aggregateForSku.
  const out = new Map();
  for (const sku of affectedSkus) {
    const skuUp = String(sku).toUpperCase();
    out.set(sku, perSku.get(skuUp));
  }
  return out;
}

/**
 * Aplica el update al snapshot doc para los SKUs dados.
 *
 * BUG FIX 2026-08-19: el Admin SDK JS trata dotted paths en `.set(x, {merge:true})`
 * como nombres literales de campo (no anida). Antes escribiamos claves como
 * `backorderBySkuApp.SKU1` que quedaban planas en el doc → los lectores no
 * las encontraban en `d.backorderBySkuApp`. Ahora armamos nested maps y
 * confiamos en `merge: true` para hacer deep merge de los sub-maps (SKUs
 * NO tocados en el recalc actual quedan intactos).
 * @param {SnapshotDeps} deps
 * @param {string} snapshotDocPath
 * @param {Map<string, {bo: number, asig: number, asigByClient: Map<string, number>, boByClient: Map<string, number>}>} perSku
 */
/**
 * E1 shadow §stock-servidor-atomico (2026-10-23): escribe un doc por SKU
 * en la colección `stock_snapshot/{SKU}` con el aggregate app-source.
 *
 * Objetivo: evitar el hot-spot del único doc global `app_config/stock_snapshot_app`
 * cuando commitPedidoCF corra en paralelo (p95 22 líneas/SKU en prod →
 * contention sobre 1 doc). Con 1 doc por SKU, dos txn que confirman el MISMO
 * SKU reintentan; dos txn sobre SKUs distintos pasan sin contención.
 *
 * **Shadow 24h**: este helper escribe en paralelo al snapshot global. En E2
 * `commitPedidoCF` leerá `stock_snapshot/{SKU}` dentro de runTransaction.
 * El snapshot global sigue para compatibilidad con lectores viejos.
 *
 * @param {SnapshotDeps} deps
 * @param {Map<string, {bo: number, asig: number, asigByClient: Map<string, number>, boByClient: Map<string, number>}>} perSku
 * @param {string} nowIso
 */
async function writePerSkuShadowSnapshot(deps, perSku, nowIso) {
  if (!perSku.size) return { written: 0 };
  const col = deps.fbDb.collection('stock_snapshot');
  /** @type {Array<[string, Record<string, any>]>} */
  const docs = [];
  for (const [sku, agg] of perSku) {
    const asigByClient = Object.fromEntries(agg.asigByClient);
    const boByClient = Object.fromEntries(agg.boByClient);
    docs.push([
      sku,
      {
        sku,
        asignadas: { total: agg.asig, byClient: asigByClient },
        backorderApp: { total: agg.bo, byClient: boByClient },
        // confirmadasSinFacturar: {} // TODO sesión 2 — incluir en aggregate
        _version: 'app_v8_shadow_e1',
        _computedAt: nowIso,
        _source: 'onPedidoWriteRecalcSnapshot',
      },
    ]);
  }

  // Mejora de velocidad 6: en lotes de hasta 400 (Firestore admite 500) en vez
  // de uno por uno. Mismos documentos y mismos datos. Si un lote falla, ese
  // lote se guarda uno por uno como antes, para que un artículo con error no
  // frene a los demás. Interruptor: feature_flags.recalc_escritura_lote_disabled.
  let written = 0;
  /** @type {Array<[string, Record<string, any>]>} */
  let pendientes = docs;
  if (typeof deps.fbDb.batch === 'function' && !(await loteDesactivado(deps))) {
    pendientes = [];
    for (let i = 0; i < docs.length; i += LOTE_STOCK_SNAPSHOT) {
      const tanda = docs.slice(i, i + LOTE_STOCK_SNAPSHOT);
      const lote = deps.fbDb.batch();
      for (const [sku, docData] of tanda) lote.set(col.doc(sku), docData, { merge: true });
      try {
        await lote.commit();
        written += tanda.length;
      } catch (e) {
        if (deps.log)
          deps.log('writePerSkuShadowSnapshot lote FAIL, uno por uno', {
            docs: tanda.length,
            err: (e && /** @type {any} */ (e).message) || String(e),
          });
        pendientes.push(...tanda);
      }
    }
  }
  for (const [sku, docData] of pendientes) {
    try {
      await col.doc(sku).set(docData, { merge: true });
      written++;
    } catch (e) {
      // No bloqueamos el write global por errores shadow. Log + sigue.
      if (deps.log)
        deps.log('writePerSkuShadowSnapshot FAIL', { sku, err: (e && e.message) || String(e) });
    }
  }
  return { written };
}

const LOTE_STOCK_SNAPSHOT = 400;

/**
 * Interruptor de la escritura en lote. Si no se puede leer, se usa el lote.
 * @param {SnapshotDeps} deps
 */
async function loteDesactivado(deps) {
  try {
    const snap = await deps.fbDb.doc('app_config/feature_flags').get();
    return (snap?.data?.() || {}).recalc_escritura_lote_disabled === true;
  } catch {
    return false;
  }
}

/**
 * @param {SnapshotDeps} deps
 * @param {string} snapshotDocPath
 * @param {Map<string, {bo: number, asig: number, asigByClient: Map<string, number>, boByClient: Map<string, number>}>} perSku
 */
async function writeSnapshot(deps, snapshotDocPath, perSku) {
  if (!perSku.size) return;
  // v554+ (bugfix): NO usar `set({field: {}}, {merge: true})` con maps vacios
  // porque el Admin SDK JS pisa el field entero con {} — deja el mapa vacio
  // (perdemos keys previas). Solucion: usar `update()` con dotted paths, que
  // hace merge nested correcto en Firestore. Como el doc debe existir para
  // update, primero garantizamos su existencia con un set base minimalista.
  //
  // v558+ (bugfix stale keys): para asigByClientSkuApp, si un cliente ANTES
  // contribuia al SKU pero AHORA no (todas sus lineas se reciclaron/cancelaron),
  // la key vieja persiste con qty stale porque solo escribimos las que estan
  // en el aggregate. Fix: leer snapshot actual y borrar (DELETE_FIELD) las
  // claves cc::sku para SKUs procesados que ya no aparecen en el aggregate.
  const ref = deps.fbDb.doc(snapshotDocPath);
  await ref.set(
    {
      sourceApp: 'app_pedidos_v3',
      updatedAtApp: new Date().toISOString(),
    },
    { merge: true }
  );
  // Leer snapshot actual para detectar claves cc::sku a borrar.
  const currentSnap = await ref.get();
  const currentData = currentSnap.exists ? currentSnap.data() || {} : {};
  const currentAsigByClient =
    (currentData.asigByClientSkuApp && typeof currentData.asigByClientSkuApp === 'object'
      ? currentData.asigByClientSkuApp
      : {}) || {};
  const currentBoByClient =
    (currentData.backorderByClientSkuApp && typeof currentData.backorderByClientSkuApp === 'object'
      ? currentData.backorderByClientSkuApp
      : {}) || {};
  const FieldValue = deps.FieldValue || (deps.fbDb.constructor && deps.fbDb.constructor.FieldValue);
  /** @type {Record<string, any>} */
  const update = {};
  for (const [sku, agg] of perSku) {
    update[`backorderBySkuApp.${sku}`] = agg.bo;
    update[`asigBySkuApp.${sku}`] = agg.asig;
    // asigByClient: escribir claves cc::sku vigentes.
    const clientesAsigEnAgg = new Set();
    for (const [cc, qty] of agg.asigByClient) {
      update[`asigByClientSkuApp.${cc}::${sku}`] = qty;
      clientesAsigEnAgg.add(cc);
    }
    // v567: boByClient — mismo pattern que asigByClient. Poblado para poder
    // mostrar en el modal cliente qué SKUs tiene esperando reposición.
    const clientesBoEnAgg = new Set();
    for (const [cc, qty] of agg.boByClient) {
      update[`backorderByClientSkuApp.${cc}::${sku}`] = qty;
      clientesBoEnAgg.add(cc);
    }
    // Stale cleanup asigByClient: claves cc::sku existentes NO en aggregate → delete.
    const skuSuffix = `::${sku}`;
    for (const key of Object.keys(currentAsigByClient)) {
      if (!key.endsWith(skuSuffix)) continue;
      const cc = key.substring(0, key.length - skuSuffix.length);
      if (clientesAsigEnAgg.has(cc)) continue;
      if (FieldValue && typeof FieldValue.delete === 'function') {
        update[`asigByClientSkuApp.${key}`] = FieldValue.delete();
      } else {
        update[`asigByClientSkuApp.${key}`] = 0;
      }
    }
    // Stale cleanup boByClient: mismo pattern.
    for (const key of Object.keys(currentBoByClient)) {
      if (!key.endsWith(skuSuffix)) continue;
      const cc = key.substring(0, key.length - skuSuffix.length);
      if (clientesBoEnAgg.has(cc)) continue;
      if (FieldValue && typeof FieldValue.delete === 'function') {
        update[`backorderByClientSkuApp.${key}`] = FieldValue.delete();
      } else {
        update[`backorderByClientSkuApp.${key}`] = 0;
      }
    }
  }
  update.updatedAtApp = new Date().toISOString();
  await ref.update(update);
}

/**
 * Recalcula el snapshot app-source para los SKUs afectados.
 * @param {SnapshotDeps} deps
 * @param {Set<string>} affectedSkus
 * @returns {Promise<{mode: 'shadow'|'active', skusRecalculated: number, snapshotDoc: string, totals: Record<string, {bo: number, asig: number}>, perSkuShadowWritten?: number}>}
 */
export async function recalcSnapshotForSkus(deps, affectedSkus) {
  const log = deps.log || (() => {});
  if (!affectedSkus.size) {
    return { mode: 'shadow', skusRecalculated: 0, snapshotDoc: '', totals: {} };
  }
  const inicio = Date.now();
  const mode = await readSyncMode(deps);
  const snapshotDoc = mode === 'active' ? SNAPSHOT_DOC_ACTIVE : SNAPSHOT_DOC_SHADOW;
  const pedidos = await loadOpenPedidos(deps);

  /** @type {Record<string, {bo: number, asig: number}>} */
  const totals = {};
  const now = Date.now();
  // Fix OOM S-10 P0 (2026-11-26): one-pass aggregate en vez de for-sku × for-pedido.
  // Reduce iteraciones de O(475 × K × 10) a O(475 × 10), bajando memory pressure
  // + CPU. Output byte-exacto con llamar aggregateForSku K veces (verificado por
  // tests en pedido-snapshot-core-oom-fix.test.js).
  const perSku = aggregateManySkus(pedidos, affectedSkus, now);
  for (const [sku, agg] of perSku.entries()) {
    totals[sku] = { bo: agg.bo, asig: agg.asig };
  }

  await writeSnapshot(deps, snapshotDoc, perSku);
  // E1 shadow §stock-servidor-atomico: paralelo escribimos stock_snapshot/{SKU}
  // Si Firestore falla individualmente no bloqueamos el main write.
  const shadowResult = await writePerSkuShadowSnapshot(deps, perSku, new Date(now).toISOString());
  log('recalcSnapshotForSkus done', {
    mode,
    skus: affectedSkus.size,
    snapshotDoc,
    perSkuShadowWritten: shadowResult.written,
    // Mejora de velocidad 6: para medir.
    pedidosLeidos: pedidos.length,
    durMs: Date.now() - inicio,
  });
  return {
    mode,
    skusRecalculated: affectedSkus.size,
    snapshotDoc,
    totals,
    perSkuShadowWritten: shadowResult.written,
  };
}
