/**
 * stock-freshness.js — pure helpers para el estado de frescura de STOCK_MAP
 * (R8 §3 — modernización masterplan 2026-11-30).
 *
 * Problema que resuelve:
 * - `STOCK_MAP` tiene 3 fuentes vivas en runtime:
 *     1. Firestore listener `app_config/stock_snapshot` (primaria, updatedAt server).
 *     2. Fetch de `stock.json` del repo (bootstrap + setInterval 15 min, fallback).
 *     3. Botón admin `syncSapStock` (manual, SL en vivo).
 * - Pre-R8 §3: cada fuente escribía STOCK_MAP incondicionalmente. El fetch
 *   periódico podía pisar datos más frescos del listener con datos viejos del
 *   repo (ventana donde el workflow GHA todavía no corrió pero sync_sap_to_firestore
 *   ya escribió un snapshot nuevo).
 * - Post-R8 §3: todas las escrituras pasan por un merge con `shouldApplyStockUpdate`
 *   que nunca retrocede el timestamp. Y la UI muestra el estado real
 *   (FRESH/STALE_KNOWN/OUTDATED/UNAVAILABLE) para no presentar stock antiguo
 *   como disponibilidad actual confirmada.
 *
 * Diseño:
 * - Pure (sin side-effects). Recibe timestamps, devuelve estado o decisión.
 * - Prioridad entre fuentes a igualdad de timestamp: firestore > syncSapStock
 *   > stockJson. Evita que un stock.json con mismo updatedAt que el listener
 *   lo pise y pierda metadata asociada.
 */

/**
 * Umbrales de frescura en milisegundos. Elegidos para coincidir con la cadencia
 * real del pipeline:
 * - CF `syncSapCatalogStockCF` corre cada 5 min (ver badge SAP Health en index.html:6807).
 * - Si pasaron más de 10 min sin update, hay algo raro (STALE_KNOWN).
 * - Si pasaron más de 1 día, el dato ya no es confiable (OUTDATED).
 */
export const FRESHNESS_THRESHOLDS = {
  FRESH_MS: 10 * 60 * 1000, // 10 min
  STALE_KNOWN_MS: 24 * 60 * 60 * 1000, // 1 día
};

/**
 * Prioridad de fuentes. A igualdad (o casi igualdad) de timestamp, la fuente
 * de mayor prioridad gana. firestore es la fuente de verdad (escrita por el
 * CF server-side). syncSapStock es manual (admin apretó el botón, SL en vivo).
 * stockJson es el fallback histórico (repo GHA cada 30 min).
 */
export const SOURCE_PRIORITY = {
  firestore: 3,
  syncSapStock: 2,
  stockJson: 1,
  unknown: 0,
};

/**
 * @typedef {'firestore' | 'syncSapStock' | 'stockJson' | 'unknown'} StockSource
 * @typedef {'FRESH' | 'STALE_KNOWN' | 'OUTDATED' | 'UNAVAILABLE' | 'SYNCING'} FreshnessStatus
 *
 * @typedef {Object} StockFreshness
 * @property {StockSource} source
 * @property {number | null} updatedAt  // ms epoch, null cuando UNAVAILABLE/SYNCING
 * @property {FreshnessStatus} status
 */

/**
 * Construye un estado SYNCING inicial. Se usa como valor de arranque de
 * STOCK_FRESHNESS en el primer boot ANTES de que llegue el primer server
 * snapshot — así el badge del header muestra "Sincronizando…" en lugar de
 * un "hace 2 h" basado en stock.json stale del repo (fix R11 §6 PERF-BOOT-01).
 *
 * @returns {StockFreshness}
 */
export function buildSyncingFreshness() {
  return {
    source: 'unknown',
    updatedAt: null,
    status: 'SYNCING',
  };
}

/**
 * ¿El estado es el bootstrap SYNCING (pre-primer-snapshot)?
 * @param {StockFreshness | null} f
 * @returns {boolean}
 */
export function isSyncing(f) {
  return !!(f && f.status === 'SYNCING');
}

/**
 * Normaliza inputs heterogéneos de timestamp a ms epoch.
 * Acepta: Firestore Timestamp (toMillis/toDate), Date, string ISO, number.
 * Retorna null si no se puede parsear (input inválido o nulo).
 * @param {*} value
 * @returns {number | null}
 */
export function toMsEpoch(value) {
  if (value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === 'object') {
    if (typeof value.toMillis === 'function') {
      try {
        const m = value.toMillis();
        return Number.isFinite(m) ? m : null;
      } catch (_e) {
        /* fallthrough */
      }
    }
    if (typeof value.toDate === 'function') {
      try {
        const d = value.toDate();
        if (d instanceof Date) {
          const t = d.getTime();
          return Number.isFinite(t) ? t : null;
        }
      } catch (_e) {
        /* fallthrough */
      }
    }
    if (typeof value.seconds === 'number') {
      return value.seconds * 1000;
    }
  }
  if (typeof value === 'string') {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/**
 * Clasifica un timestamp en un estado de frescura.
 * @param {number | null} updatedAtMs — epoch ms. null → UNAVAILABLE.
 * @param {number} nowMs — epoch ms actual (inyectable para tests).
 * @returns {FreshnessStatus}
 */
export function classifyFreshness(updatedAtMs, nowMs) {
  if (updatedAtMs == null || !Number.isFinite(updatedAtMs)) return 'UNAVAILABLE';
  const age = nowMs - updatedAtMs;
  // Timestamps en el futuro se tratan como FRESH (clock skew leve). Más de
  // 1 min adelantado → UNAVAILABLE para no mostrar algo imposible.
  if (age < -60 * 1000) return 'UNAVAILABLE';
  if (age < FRESHNESS_THRESHOLDS.FRESH_MS) return 'FRESH';
  if (age < FRESHNESS_THRESHOLDS.STALE_KNOWN_MS) return 'STALE_KNOWN';
  return 'OUTDATED';
}

/**
 * Decide si un update entrante debe aplicarse a STOCK_MAP, comparado contra
 * el estado actual. Previene regresiones (datos viejos pisando datos nuevos)
 * manteniendo la monotonicidad del timestamp.
 *
 * Regla:
 * 1. Si el estado actual no tiene updatedAt válido → aplicar.
 * 2. Si incoming tiene updatedAt válido más nuevo que current → aplicar.
 * 3. Si incoming es exactamente el mismo timestamp Y tiene prioridad >= actual
 *    → aplicar (permite upgrade de fuente, ej. firestore llega después de stockJson
 *    con mismo updatedAt del serverSync).
 * 4. En cualquier otro caso → rechazar (anti-regresión).
 *
 * @param {StockFreshness | null} current — estado actual (null si primer load).
 * @param {{ source: StockSource, updatedAtMs: number | null }} incoming
 * @returns {{ apply: boolean, reason: string }}
 */
export function shouldApplyStockUpdate(current, incoming) {
  if (!incoming || typeof incoming !== 'object') {
    return { apply: false, reason: 'incoming-invalid' };
  }
  const incomingAt = incoming.updatedAtMs;
  const incomingSource = incoming.source || 'unknown';
  // Si incoming no trae timestamp válido y ya tenemos algo, rechazamos
  // (no podemos comparar, mejor no tocar).
  if (incomingAt == null || !Number.isFinite(incomingAt)) {
    if (current && current.updatedAt != null) {
      return { apply: false, reason: 'incoming-no-timestamp-current-exists' };
    }
    // Primer load sin timestamp — aceptamos pero marcamos UNAVAILABLE.
    return { apply: true, reason: 'first-load-no-timestamp' };
  }
  if (!current || current.updatedAt == null) {
    return { apply: true, reason: 'current-empty' };
  }
  const currentAt = current.updatedAt;
  if (incomingAt > currentAt) {
    return { apply: true, reason: 'incoming-newer' };
  }
  if (incomingAt === currentAt) {
    const incomingPrio = SOURCE_PRIORITY[incomingSource] ?? 0;
    const currentPrio = SOURCE_PRIORITY[current.source] ?? 0;
    if (incomingPrio >= currentPrio) {
      return { apply: true, reason: 'same-timestamp-same-or-higher-priority' };
    }
    return { apply: false, reason: 'same-timestamp-lower-priority' };
  }
  // incomingAt < currentAt — regresión. Rechazar.
  return { apply: false, reason: 'incoming-older' };
}

/**
 * Construye un objeto StockFreshness a partir de una fuente + timestamp + now.
 * @param {StockSource} source
 * @param {number | null} updatedAtMs
 * @param {number} nowMs
 * @returns {StockFreshness}
 */
export function buildFreshness(source, updatedAtMs, nowMs) {
  const normalizedSource = SOURCE_PRIORITY[source] != null ? source : 'unknown';
  const normalizedAt = updatedAtMs != null && Number.isFinite(updatedAtMs) ? updatedAtMs : null;
  return {
    source: normalizedSource,
    updatedAt: normalizedAt,
    status: classifyFreshness(normalizedAt, nowMs),
  };
}

/**
 * Textos legibles por el VDE para el badge del header. Español neutro, sin
 * acentos en el label para evitar sustos de encoding; la descripción (title)
 * sí usa acentos porque es tooltip y nos sirve que sea rica.
 *
 * Los umbrales en texto se derivan de FRESHNESS_THRESHOLDS para evitar drift.
 *
 * @param {StockFreshness} f
 * @param {number} nowMs
 * @returns {{ label: string, title: string, css: 'sap-ok' | 'sap-warn' | 'sap-err' | 'sap-unknown' }}
 */
export function describeFreshness(f, nowMs) {
  // R11 §6 PERF-BOOT-01 (2026-11-30): estado SYNCING inicial mientras aún no
  // llegó el primer server snapshot. Antes de este fix, el badge mostraba el
  // ageMs computado contra stock.json stale del repo (ej. "hace 2 h"), lo que
  // sugería al VDE que ese era el dato actual. Ahora se diferencia la fase
  // de bootstrap de un dato real aunque viejo.
  if (f && f.status === 'SYNCING') {
    return {
      label: 'Sincronizando…',
      title:
        'Esperando el primer snapshot de stock desde el server. Si el badge no cambia en ~30s puede haber un throttle de AppCheck o un corte de conexion.',
      css: 'sap-unknown',
    };
  }
  if (!f || f.status === 'UNAVAILABLE') {
    return {
      label: 'Sin fuente de stock',
      title:
        'No hay un snapshot de stock disponible. La app esta en modo offline o el primer sync todavia no corrio.',
      css: 'sap-unknown',
    };
  }
  const ageMs = nowMs - (f.updatedAt ?? nowMs);
  const human = humanizeAge(ageMs);
  const sourceLabel = humanizeSource(f.source);
  if (f.status === 'FRESH') {
    return {
      label: 'Stock actualizado ' + human,
      title: 'Stock FRESH (ultima actualizacion hace ' + human + '). Fuente: ' + sourceLabel + '.',
      css: 'sap-ok',
    };
  }
  if (f.status === 'STALE_KNOWN') {
    return {
      label: 'Ultimo stock conocido: ' + human,
      title:
        'Stock STALE_KNOWN (ultima actualizacion hace ' +
        human +
        '). Puede no reflejar movimientos recientes. Fuente: ' +
        sourceLabel +
        '.',
      css: 'sap-warn',
    };
  }
  // OUTDATED
  return {
    label: 'Stock desactualizado: ' + human,
    title:
      'Stock OUTDATED (ultima actualizacion hace ' +
      human +
      ' - mas de 1 dia). Verifica SAP antes de operar. Fuente: ' +
      sourceLabel +
      '.',
    css: 'sap-err',
  };
}

/**
 * @param {number} ageMs
 * @returns {string}
 */
export function humanizeAge(ageMs) {
  if (!Number.isFinite(ageMs) || ageMs < 0) return 'ahora';
  const min = Math.floor(ageMs / 60000);
  if (min < 1) return 'ahora';
  if (min < 60) return 'hace ' + min + ' min';
  const h = Math.floor(min / 60);
  if (h < 24) return 'hace ' + h + ' h';
  const d = Math.floor(h / 24);
  return 'hace ' + d + ' d';
}

/**
 * @param {StockSource} source
 * @returns {string}
 */
export function humanizeSource(source) {
  switch (source) {
    case 'firestore':
      return 'Firestore (sync CF)';
    case 'syncSapStock':
      return 'SAP SL (manual)';
    case 'stockJson':
      return 'stock.json (repo)';
    default:
      return 'desconocida';
  }
}
