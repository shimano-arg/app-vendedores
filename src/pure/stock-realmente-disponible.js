// @ts-check
import { getStockBreakdown, invalidateStockBreakdownCache } from './stock-breakdown.js';

/**
 * v701 (2026-08-28): Stock realmente disponible para vender.
 *
 * Contexto: Mariano decidio 2026-08-28 que la app sea dueña del stock. Al
 * enviar una SQ a SAP, esas unidades quedan comprometidas y no deben
 * ofrecerse al siguiente vendedor. Idem para BO/ASIG open: son demanda
 * pendiente que reservan stock futuro.
 *
 * Fórmula:
 *   disponible_real(sku) =
 *     max(0, stockFisico(sku) - Σ qtyOpen de todas las lineas en pedidos-app
 *            open con state IN ('confirmed', 'BO', 'ASIG'))
 *
 * Dedup: cada linea del pedido cuenta una sola vez (por indice). Si el mismo
 * cliente pide el mismo SKU en 2 pedidos-app distintos (dups heredados de
 * SAP), cuentan las 2 lineas — son 2 compromisos separados. Si un pedido
 * tiene 2 lineas con el mismo SKU (split v600: confirmed + BO), cuentan
 * ambas — son la misma demanda pero cada linea reserva su qty.
 *
 * Excluye:
 * - Pedidos con closedAt != null (ya cerrados)
 * - Lineas con state IN ('invoiced', 'cancelled', 'recycled', 'legacy')
 * - Lineas con qtyOpen <= 0
 */

/**
 * @typedef {Object} PedidoLike
 * @property {any} [closedAt]
 * @property {Array<any>} [lines]
 * @property {string} [clientCardCode]
 * @property {string} [_fsId]
 * @property {string} [_id]
 */

/**
 * @typedef {Object} WaitlistEntryLike
 * @property {string} [source] Origen del entry — solo 'stock-asignado-batch' (CPST) reserva stock.
 * @property {string} [clientCardCode] CardCode SAP del cliente (para getStockPorCliente).
 * @property {Array<{code?: string, qty?: number}>} [items] Items del waitlist.
 *
 * @typedef {Object} StockRealDeps
 * @property {(sku: string) => number} getStockFisico Lookup del stock fisico (dep 11).
 * @property {Array<PedidoLike>} pedidos Lista de pedidos-app (typicamente globalPedidos).
 * @property {Array<WaitlistEntryLike>} [waitlistEntries] Opcional, v1198: entries de
 *   revision_waitlist. Solo los que tienen source='stock-asignado-batch' (CPST)
 *   reservan stock — las items del CPST ya estaban reservadas como ASIG para el
 *   cliente, y pasar al waitlist no debe liberarlas (sino otro VDE las robaria).
 *   Entries normales (VDE carga pedido manual) NO reservan — son pre-carga.
 * @property {boolean} [snapshotAgregados] Usar los totales del servidor (ver stock-agregados-deps.js).
 * @property {(sku: string) => number} [getAsignadaBySku]
 * @property {(sku: string) => number} [getConfirmadaBySku]
 */

/**
 * @param {((sku: string) => number) | undefined} fn
 * @param {string} sku
 * @returns {number}
 */
function _agregado(fn, sku) {
  return typeof fn === 'function' ? Number(fn(sku)) || 0 : 0;
}

/**
 * Estados que reservan stock. `confirmed` fue enviado a SAP pero aun no
 * facturado; `BO` espera stock futuro; `ASIG` ya tiene stock reservado FIFO.
 */
const _STATES_QUE_RESERVAN = new Set(['confirmed', 'BO', 'ASIG']);

// v957/v959: constantes para expiracion de reserva.
// v1198 (2026-10-08): bajado 15 -> 7 dias por pedido Mariano. Aplica ASIG + confirmed.
// v1388 (2026-10-21): BO NO vence a los 7 dias (regla CLAUDE.md §37). Hard cap
// de 90 dias como red de seguridad. confirmed sigue con 7 dias pero con hard
// cap de 60 dias sobre confirmedAt (regla §38). ASIG no cambia.
const RESERVA_TTL_DAYS = 7;
const _BO_TTL_DAYS = 90; // §37: BO no vence a 7d, red seguridad a 90d.
const CONFIRMED_HARD_CAP_DAYS = 60; // §38: aunque confirmedAt reciente, 60d es el tope duro.
// v8 §E1 (2026-11-17 Reparto dep 12): hard cap para líneas enTransito.
// ASIG+enTransito: 30d. confirmed+enTransito: usa CONFIRMED_HARD_CAP_DAYS (60d).
const ASIG_TRANSITO_HARD_CAP_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Normaliza un valor a timestamp ms. Acepta:
 *   - null/undefined → null
 *   - number → tal cual
 *   - Date → .getTime()
 *   - Firestore Timestamp (toMillis()) → .toMillis()
 *   - plain {seconds, nanoseconds?} → seconds*1000 + nanoseconds/1e6
 *   - string ISO → Date.parse (null si NaN)
 *   - cualquier otro → null
 *
 * Bug reportado por auditor (2026-10-02): `new Date(firestoreTimestamp).getTime()`
 * devuelve NaN, Number.isFinite(NaN)===false, el bloque de expiracion se saltea
 * silenciosamente y la fn se comporta como "reserva para siempre".
 *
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
 * v957 (Fase 2, 2026-09-16): decide si una linea reserva stock.
 * v959 (2026-09-16): agrega expiracion 15 dias desde asigAt para ASIG.
 * v963 (2026-09-17): agrega expiracion 15 dias desde confirmedAt/asigAt para
 *   confirmed. Rationale: si Santi no factura una SQ en 15d, el stock debe
 *   quedar disponible para otros pedidos (evita deuda tecnica de reservas
 *   olvidadas). La SQ sigue viva en SAP — solo la app deja de considerarla
 *   como reserva. Panel admin muestra las expiradas para revision manual.
 *   NO se aplica regla tier (P/A/B/C) porque 100% de clientes tienen
 *   cliTipo='unknown' al 2026-09-17 — el tier no discriminaria nada.
 * v969 (2026-09-17): agrega expiracion 15 dias desde pedido.createdAt para
 *   BO. Rationale: BOs olvidados (pedido de hace >15d que nunca llego stock)
 *   deben dejar de reservar demanda futura — si el vendedor no lo actualizo
 *   ni cancelo, probablemente el cliente ya no lo espera. La linea sigue
 *   viva en la app pero deja de bloquear stock para pedidos nuevos.
 *
 * Reglas:
 * - state='BO' con pedido.createdAt > 15d atras: no reserva (expirada)
 * - state='BO' con createdAt <= 15d o sin createdAt: reserva
 * - state='confirmed' con asigReserva===false: no reserva (v1269: toggle admin desde modal Stock Asignado)
 * - state='confirmed' con confirmedAt > 15d atras: no reserva (expirada)
 * - state='confirmed' con confirmedAt <= 15d o sin confirmedAt: reserva
 * - state='ASIG' con asigReserva===false: no reserva (cliente B/C)
 * - state='ASIG' con asigAt > 15d atras: no reserva (expirada)
 * - state='ASIG' con asigReserva!=false y asigAt<=15d o sin asigAt: reserva
 * - cualquier otro state: no reserva
 *
 * @param {any} line
 * @param {number} [nowMs] timestamp ms, inyectable para tests. Default Date.now().
 * @param {any} [pedido] pedido padre — para leer confirmedAt/createdAt
 *   (que viven en el pedido, no en la linea). Opcional para backwards-compat
 *   con callers que solo pasan la linea. Sin pedido, ni confirmed ni BO
 *   expiran nunca (comportamiento pre-v963/v969).
 * @param {{log?: (type:string, payload:Record<string, unknown>) => void, pedidoId?: string, lineIndex?: number}} [opts]
 *   v8 §E2 FIX-A2 (2026-11-17): callback opcional para diagnóstico. Si viene
 *   `log`, se invoca cuando la rama `enTransito=true` hace fail-open por
 *   falta de fecha de referencia (`transito_source_missing`). Compat 100%
 *   con callers existentes (sin opts → skip silencioso).
 * @returns {boolean}
 */
export function lineReservesStock(line, nowMs, pedido, opts) {
  if (!line) return false;
  const state = line.state;
  if (state === 'BO') {
    // v1392 (2026-10-21, CLAUDE.md §40 reemplaza §34): BO NO reserva stock.
    // El back order es cola de clientes esperando reparto + base de forecast.
    // Reservan solo ASIG + confirmed + waitlistCpst.
    // El TTL §37 90d sobre createdAt se mantiene en el bucket backorderApp
    // (para filtrar cola y forecast) pero NO afecta reservas.
    return false;
  }
  if (state === 'confirmed') {
    // v1269 (2026-10-14): asigReserva=false libera reserva tambien para confirmed.
    if (line.asigReserva === false || line.asigReserva === 0) return false;
    // v1400 §40.8 D3: SQ ya convertida a SO en SAP → no reservar (doble conteo).
    if (pedido && pedido.transferidoSAP && pedido.transferidoSAP.orderDocEntry != null) {
      return false;
    }
    // v8 §E1 (2026-11-17): línea en tránsito dep 12 — ignora soft TTL 7d.
    // Hard cap CONFIRMED_HARD_CAP_DAYS (60d) desde confirmedAtTransito ||
    // confirmedAt || createdAt. Fail-open: si no hay fecha de referencia,
    // reserva (defensa — una línea tránsito indatable es edge case raro).
    if (line.enTransito === true) {
      const now = typeof nowMs === 'number' ? nowMs : Date.now();
      const refIso =
        line.confirmedAtTransito || (pedido && pedido.confirmedAt) || (pedido && pedido.createdAt);
      if (refIso) {
        const refMs = toMillisSafe(refIso);
        if (refMs !== null) {
          const ageDays = (now - refMs) / DAY_MS;
          if (ageDays > CONFIRMED_HARD_CAP_DAYS) return false;
        }
      } else if (opts && typeof opts.log === 'function') {
        // v8 §E2 FIX-A2: fail-open sin fecha → log diagnóstico.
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
    // Camino histórico (sin enTransito): soft 7d + hard cap 60d desde confirmedAt.
    if (!pedido || !pedido.confirmedAt) return false;
    const confirmedAtMs = toMillisSafe(pedido.confirmedAt);
    if (confirmedAtMs === null) return false;
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const ageDays = (now - confirmedAtMs) / DAY_MS;
    if (ageDays > RESERVA_TTL_DAYS) return false;
    if (ageDays > CONFIRMED_HARD_CAP_DAYS) return false;
    return true;
  }
  if (state === 'ASIG') {
    // v1402 §40.10: ASIG siempre reserva (dentro de TTL), sin excepción.
    // v8 §E1 (2026-11-17): si la línea está en tránsito dep 12, ignora TTL soft
    // 7d de asigAt. Hard cap ASIG_TRANSITO_HARD_CAP_DAYS (30d) desde
    // asigAtTransito || asigAt || pedido.createdAt. Fail-open si no hay fecha.
    if (line.enTransito === true) {
      const now = typeof nowMs === 'number' ? nowMs : Date.now();
      const refIso = line.asigAtTransito || line.asigAt || (pedido && pedido.createdAt);
      if (refIso) {
        const refMs = toMillisSafe(refIso);
        if (refMs !== null) {
          const ageDays = (now - refMs) / DAY_MS;
          if (ageDays > ASIG_TRANSITO_HARD_CAP_DAYS) return false;
        }
      } else if (opts && typeof opts.log === 'function') {
        // v8 §E2 FIX-A2: fail-open sin fecha → log diagnóstico.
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
    // Camino histórico (sin enTransito): soft 7d desde asigAt.
    if (line.asigAt) {
      const asigAtMs = toMillisSafe(line.asigAt);
      if (asigAtMs !== null) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const ageDays = (now - asigAtMs) / DAY_MS;
        if (ageDays > RESERVA_TTL_DAYS) return false;
      }
    }
    return true;
  }
  return false;
}

/**
 * v1391 (2026-10-21, §39): wrapper fino sobre getStockBreakdown.
 * Preserva el shape histórico (number). Lógica dentro: libre del breakdown.
 *
 * @param {string} sku
 * @param {StockRealDeps} deps
 * @param {{now?: number}} [opts] - v959: now inyectable para tests.
 * @returns {number} Stock disponible >= 0.
 */
export function getStockRealmenteDisponible(sku, deps, opts) {
  return getStockBreakdown(sku, deps, opts).libre;
}

/**
 * Calcula el desglose por cliente: cuanto del stock esta reservado por ESTE
 * cliente vs por OTROS. Para la UI del modal Pedido en Espera donde el
 * "libre para la venta" se calcula desde la perspectiva del cliente actual:
 * las reservas del mismo cliente NO cuentan como "ocupando stock ajeno".
 *
 * v713.1 (2026-08-28): pedido de Mariano — si REBORN tiene 6u ASIG y pide
 * 2 mas, quiero ver:
 *   - reservadasPorCliente: 6 (las de el mismo)
 *   - libreParaCliente: 6 (fisico - reservas de OTROS = 6 - 0 = 6)
 *   - Pero al confirmar, el disponible REAL sigue siendo 0 (fisico - TODAS
 *     las reservas = 6 - 6 = 0). Sus 2u nuevas caen en BO.
 *
 * v1391 (2026-10-21, §39): wrapper sobre getStockBreakdown. Preserva el
 * shape histórico {fisico, reservadasPorCliente, reservadasPorOtros, ...}
 * mapeado desde los buckets porCliente del breakdown.
 *
 * @param {string} sku
 * @param {string} cardCode CardCode del cliente actual
 * @param {StockRealDeps} deps
 * @param {{now?: number}} [opts] - v959: now inyectable para tests.
 * @returns {{fisico: number, reservadasPorCliente: number, reservadasPorOtros: number, libreParaCliente: number, disponibleReal: number, yaEnOtroPedido: {pedidoId: string, qtyOpen: number, state: string}[]}}
 */
export function getStockPorCliente(sku, cardCode, deps, opts) {
  const skuUp = String(sku || '').toUpperCase();
  const ccUp = String(cardCode || '').trim();
  const b = getStockBreakdown(skuUp, deps, opts);
  const fisico = b.fisicoDep11;
  if (!skuUp || !ccUp) {
    return {
      fisico,
      reservadasPorCliente: 0,
      reservadasPorOtros: 0,
      libreParaCliente: fisico,
      disponibleReal: fisico,
      yaEnOtroPedido: [],
    };
  }
  let reservadasPorCliente = 0;
  let reservadasPorOtros = 0;
  const yaEnOtroPedido = [];
  // v1392 §40: BO NO reserva, no cuenta como "reserva ajena" ni propia.
  // Las reservas son solo confirmed + ASIG + waitlistCpst.
  const buckets = [
    { bk: b.confirmadasSinFacturar, state: 'confirmed' },
    { bk: b.asignadas, state: 'ASIG' },
    { bk: b.waitlistCpst, state: 'WAITLIST_CPST' },
  ];
  for (const { bk, state } of buckets) {
    for (const c of bk.porCliente) {
      if (c.cardCode === ccUp) {
        reservadasPorCliente += c.qty;
        for (const o of c.origins || []) {
          yaEnOtroPedido.push({ pedidoId: o.pedidoId, qtyOpen: o.qty, state });
        }
      } else {
        reservadasPorOtros += c.qty;
      }
    }
  }
  // Reservas de pedidos que este usuario no puede cargar (otros vendedores):
  // lo que suma el total del servidor por encima de lo que se ve acá.
  if (deps && deps.snapshotAgregados === true) {
    reservadasPorOtros +=
      Math.max(
        0,
        _agregado(deps.getConfirmadaBySku, skuUp) - b.confirmadasSinFacturar.totalFisico
      ) + Math.max(0, _agregado(deps.getAsignadaBySku, skuUp) - b.asignadas.totalFisico);
  }
  return {
    fisico,
    reservadasPorCliente,
    reservadasPorOtros,
    libreParaCliente: Math.max(0, fisico - reservadasPorOtros),
    disponibleReal: Math.max(0, fisico - reservadasPorCliente - reservadasPorOtros),
    yaEnOtroPedido,
  };
}

// v809 (2026-09-04, Loop iter 6): memoization de getStockPorCliente.
// _renderWaitlistCard llama esta fn en un loop por SKU (hasta 30-50 por
// cliente) y en cada tick de UI (edit qty, agregar SKU). Sin cache, cada
// call itera todo globalPedidos (500+ pedidos en clientes grandes) → 15-25k
// ops/frame. Bench iter 1 midio 142 µs/call, no cache — target −60% en
// repeat calls al mismo (sku, cardCode).
//
// Estrategia:
// - WeakMap keyed por pedidos array ref. Cuando globalPedidos se reemplaza
//   por nueva ref (Firestore onSnapshot), el WeakMap se GC → invalidacion
//   automatica.
// - Sub-cache por key = sku|cardCode|fisico. Incluir fisico invalida al
//   cambiar stock snapshot (fisico viene de deps.getStockFisico).
// - TTL fallback 5s: safety net contra mutacion in-place de globalPedidos
//   (v786 optimistic update lo hace). Entries con edad > 5s se descartan.
//
// Test unit: cache hit al 2do call con mismos args, miss al cambiar
// cardCode/sku/fisico, invalidacion al cambiar pedidos ref.
/** @type {WeakMap<object, Map<string, {result: any, ts: number}>>} */
const _stockPorClienteMemo = new WeakMap();
const MEMO_TTL_MS = 5000;

/**
 * Version memoizada de getStockPorCliente. Misma API + cache.
 *
 * @param {string} sku
 * @param {string} cardCode
 * @param {StockRealDeps} deps
 * @param {{now?: number}} [opts]
 * @returns {ReturnType<typeof getStockPorCliente>}
 */
export function getStockPorClienteMemo(sku, cardCode, deps, opts) {
  const pedidos = deps && deps.pedidos;
  // Si pedidos no es un array/obj (edge case bootstrap), fallback sin cache.
  if (!pedidos || typeof pedidos !== 'object') {
    return getStockPorCliente(sku, cardCode, deps, opts);
  }
  const skuUp = String(sku || '').toUpperCase();
  const ccUp = String(cardCode || '').trim();
  const fisico =
    skuUp && deps && typeof deps.getStockFisico === 'function'
      ? Number(deps.getStockFisico(skuUp)) || 0
      : 0;
  const agregados =
    deps.snapshotAgregados === true
      ? _agregado(deps.getConfirmadaBySku, skuUp) + '/' + _agregado(deps.getAsignadaBySku, skuUp)
      : '';
  const key = skuUp + '|' + ccUp + '|' + fisico + '|' + agregados;

  let bucket = _stockPorClienteMemo.get(pedidos);
  const now = Date.now();
  if (bucket) {
    const cached = bucket.get(key);
    if (cached && now - cached.ts < MEMO_TTL_MS) {
      return cached.result;
    }
  } else {
    bucket = new Map();
    _stockPorClienteMemo.set(pedidos, bucket);
  }
  // v1582 §PERF2: miss en este memo (cache key cambió por fisico/sku/cardCode
  // o entry expiró TTL) → invalidar el memo global de getStockBreakdown para
  // evitar leer el breakdown stale. Garantiza consistencia aunque el consumer
  // no haya llamado `invalidateStockBreakdownCache()` desde su listener.
  invalidateStockBreakdownCache();
  const result = getStockPorCliente(sku, cardCode, deps, opts);
  bucket.set(key, { result, ts: now });
  return result;
}

/**
 * v1380 (2026-10-20, fix H1): disponibilidad para pedido ORIGINADO en Stock
 * Asignado (CPST). Replica exacta de la formula del preview CPST
 * (`_cpstRenderPreview` v1362, `index.html:16872-16898`).
 *
 * Formula:
 *   firmesPropias = reservadasPorCliente(C)  (ASIG+confirmed vivas del cliente C)
 *   residual      = max(fisico - resPropias(C) - resOtros, 0)
 *   disp          = min(fisico, firmesPropias + residual)
 *
 * Por que: para un pedido ex-ASIG del cliente C, la ASIG(C) ya reservo el
 * stock para C. No tiene que restarse en su propia contra (como hace la
 * formula global `getStockRealmenteDisponible`). Si lo hiciera, pedidos
 * ex-ASIG con qty <= Reservado(propio) irian 100% a BO + app_only → SAP
 * nunca recibe (bug H1 confirmado 2026-10-20, ver docs/auditoria/).
 *
 * REGLA (CLAUDE.md §32 + §33): usar SOLO cuando el pedido es ex-ASIG,
 * identificado por `source='stock-asignado-batch'` o `pedidosOrigenes[]`
 * populated. Aplicarlo a pedidos normales crea bug H2 (reservas fantasma).
 *
 * @param {string} sku
 * @param {string} cardCode
 * @param {StockRealDeps} deps
 * @param {{now?: number}} [opts]
 * @returns {number} Stock disponible >= 0 para el cliente C en pedido ex-ASIG.
 */
export function getStockUtilizableParaClienteExAsig(sku, cardCode, deps, opts) {
  // v1391 (§39): delegado a breakdown.utilizablePara (mismo cálculo).
  if (cardCode) return getStockBreakdown(sku, deps, opts).utilizablePara(cardCode);
  const r = getStockPorCliente(sku, cardCode, deps, opts);
  const fisico = Number(r.fisico) || 0;
  if (fisico <= 0) return 0;
  const resPropias = Number(r.reservadasPorCliente) || 0;
  const resOtros = Number(r.reservadasPorOtros) || 0;
  const residual = Math.max(fisico - resPropias - resOtros, 0);
  return Math.min(fisico, resPropias + residual);
}

/**
 * Reset del cache — solo para tests.
 */
export function _resetStockPorClienteMemo() {
  // WeakMap no tiene clear(). Reasignamos, pero como es const, en su lugar
  // borramos todas las entries manualmente via API publica: no hay API para
  // enumerar WeakMap. Workaround: crear nueva WeakMap y reasignar via closure
  // no funciona con const. Solucion: exponemos el store y usamos delete + set
  // vacio en cada key conocida. Para tests, tipicamente el test pasa nuevos
  // pedidos arrays cada vez, asi que el WeakMap ni se toca — solo hace falta
  // resetear cuando el test reusa el mismo pedidos array a proposito.
  // Aqui no hacemos nada — los tests que necesiten reset deben usar arrays
  // distintos por escenario. Esta fn queda como marker para docs.
}

/**
 * Calcula el desglose (fisico, comprometido, real) para mostrar en UI.
 *
 * @param {string} sku
 * @param {StockRealDeps} deps
 * @param {{now?: number}} [opts] - v959: now inyectable para tests.
 * @returns {{fisico: number, comprometido: number, real: number, breakdown: {confirmed: number, BO: number, ASIG: number}}}
 */
/**
 * v1391 (§39): wrapper sobre getStockBreakdown.
 * @param {string} sku
 * @param {StockRealDeps} deps
 * @param {{now?: number}} [opts]
 * @returns {{fisico: number, comprometido: number, real: number, breakdown: {confirmed: number, BO: number, ASIG: number, WAITLIST_CPST: number}}}
 */
export function getStockDesglose(sku, deps, opts) {
  const b = getStockBreakdown(sku, deps, opts);
  return {
    fisico: b.fisicoDep11,
    comprometido: b.reservadasTotal,
    real: b.libre,
    breakdown: {
      confirmed: b.confirmadasSinFacturar.total,
      BO: b.backorderApp.total,
      ASIG: b.asignadas.total,
      WAITLIST_CPST: b.waitlistCpst.total,
    },
  };
}
