// @ts-check
/**
 * P0 stock reservation ledger.
 *
 * `stock_snapshot_app` is an asynchronous projection of pedidos.  It is useful
 * to render stock, but it is deliberately NOT used as a concurrency guard.
 * This module keeps the guard in one Firestore document per (SKU, depósito),
 * read and updated in the same transaction as the pedido mutation.
 *
 * The ledger is opt-in.  It must be bootstrapped from a complete SAP export
 * before `app_config/stock_reservation_ledger_control.enabled` is turned on.
 * Failing closed while enabled is intentional: a missing/stale source must
 * never be interpreted as "zero reservations".
 */

export const STOCK_RESERVATION_LEDGER_CONTROL = 'stock_reservation_ledger_control';
export const STOCK_RESERVATION_LEDGER_COLLECTION = 'stock_reservation_ledger';
export const DEFAULT_MAX_SNAPSHOT_AGE_MS = 30 * 60 * 1000;
const SAP_DERIVED_SNAPSHOT_SOURCES = new Set([
  'SAP',
  'CF-SCHEDULED',
  'GHA-CRON',
  'MANUAL-DISPATCH',
  'SAP_SYNC',
  'SAP_SERVICELAYER',
]);

/**
 * `stock_snapshot.source` names the writer, rather than the upstream system.
 * These writers have fetched the net quantities from SAP Service Layer. Any
 * other value remains fail-closed.
 * @param {any} source
 */
export function isSapDerivedSnapshotSource(source) {
  return SAP_DERIVED_SNAPSHOT_SOURCES.has(String(source || '').toUpperCase());
}

/** @param {any} value */
export function toMillisSafe(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === 'object') {
    if (typeof value.toMillis === 'function') {
      try {
        const parsed = value.toMillis();
        return Number.isFinite(parsed) ? parsed : null;
      } catch (_) {
        return null;
      }
    }
    if (typeof value.seconds === 'number') {
      const nanos = typeof value.nanoseconds === 'number' ? value.nanoseconds : 0;
      return value.seconds * 1000 + nanos / 1e6;
    }
  }
  return null;
}

/** @param {string} sku @param {number} warehouse */
export function reservationLedgerId(sku, warehouse) {
  return `${Number(warehouse)}--${encodeURIComponent(
    String(sku || '')
      .toUpperCase()
      .trim()
  )}`;
}

/** @param {string} sku @param {number} warehouse */
function keyOf(sku, warehouse) {
  return `${String(sku || '')
    .toUpperCase()
    .trim()}|${Number(warehouse)}`;
}

/** @param {any} errorCode @param {string} message @param {any} [data] */
export function reservationLedgerError(errorCode, message, data) {
  const error = /** @type {any} */ (new Error(message));
  error._errorCode = errorCode;
  error._data = data || {};
  return error;
}

/**
 * Reads the feature control and all ledger rows touched by deltas.  A caller
 * must invoke it before its transaction's writes.  `sourceByKey` is only
 * required for positive deltas: releases are safe even while SAP is down.
 *
 * @param {{tx:any, fbDb:any, deltas:Array<{sku:string, warehouse:number, delta:number}>, sourceByKey?:Map<string, {sapNetAvailable:any, snapshotUpdatedAt:any, source?:any, complete?:boolean}>, nowMs:number}} input
 */
export async function readReservationLedgerInTransaction(input) {
  const { tx, fbDb, deltas, sourceByKey, nowMs } = input;
  const controlRef = fbDb.collection('app_config').doc(STOCK_RESERVATION_LEDGER_CONTROL);
  const controlSnap = await tx.get(controlRef);
  const control = controlSnap.exists ? controlSnap.data() || {} : {};
  if (control.enabled !== true) return { enabled: false, rows: new Map(), control };

  /** @type {Map<string, {ref:any, data:any, sku:string, warehouse:number}>} */
  const rows = new Map();
  for (const raw of deltas || []) {
    const sku = String(raw && raw.sku ? raw.sku : '')
      .toUpperCase()
      .trim();
    const warehouse = Number(raw && raw.warehouse);
    if (!sku || (warehouse !== 11 && warehouse !== 12)) {
      throw reservationLedgerError(
        'STOCK_RESERVATION_UNVERIFIABLE',
        'No se pudo verificar la reserva: SKU o depósito inválido.',
        { sku, warehouse }
      );
    }
    const key = keyOf(sku, warehouse);
    if (rows.has(key)) continue;
    const ref = fbDb
      .collection(STOCK_RESERVATION_LEDGER_COLLECTION)
      .doc(reservationLedgerId(sku, warehouse));
    const snap = await tx.get(ref);
    if (!snap.exists) {
      throw reservationLedgerError(
        'STOCK_RESERVATION_UNVERIFIABLE',
        `No hay saldo inicializado para ${sku} en depósito ${warehouse}. No se creó ninguna reserva.`,
        { sku, warehouse, reason: 'ledger_missing' }
      );
    }
    const data = snap.data() || {};
    if (
      data.active !== true ||
      data.complete !== true ||
      String(data.sku || '')
        .toUpperCase()
        .trim() !== sku ||
      Number(data.warehouse) !== warehouse
    ) {
      throw reservationLedgerError(
        'STOCK_RESERVATION_UNVERIFIABLE',
        `El saldo de ${sku} en depósito ${warehouse} no está completo o no coincide con su fuente.`,
        { sku, warehouse, reason: 'ledger_invalid' }
      );
    }
    const reservedApp = Number(data.reservedApp);
    const sapDeductedApp = Number(data.sapDeductedApp || 0);
    if (
      !Number.isFinite(reservedApp) ||
      reservedApp < 0 ||
      !Number.isFinite(sapDeductedApp) ||
      sapDeductedApp < 0 ||
      sapDeductedApp > reservedApp
    ) {
      throw reservationLedgerError(
        'STOCK_RESERVATION_UNVERIFIABLE',
        `El saldo de ${sku} en depósito ${warehouse} tiene cantidades inválidas.`,
        { sku, warehouse, reason: 'ledger_quantities_invalid' }
      );
    }
    rows.set(key, { ref, data, sku, warehouse });
  }

  // Only additions need a current, complete SAP source.  A release cannot
  // create an over-assignment, so it remains available during a source outage.
  const positiveKeys = new Set();
  for (const d of deltas || []) {
    if (Number(d && d.delta) > 0) positiveKeys.add(keyOf(d.sku, d.warehouse));
  }
  if (positiveKeys.size > 0) {
    const maxAgeMs = Number(control.maxSnapshotAgeMs) || DEFAULT_MAX_SNAPSHOT_AGE_MS;
    for (const [key, row] of rows) {
      if (!positiveKeys.has(key)) continue;
      const source = sourceByKey && sourceByKey.get(key);
      const sapNetAvailable = Number(source && source.sapNetAvailable);
      const snapshotAtMs = toMillisSafe(source && source.snapshotUpdatedAt);
      const sourceSystem = source && source.source;
      if (
        !source ||
        !isSapDerivedSnapshotSource(sourceSystem) ||
        source.complete !== true ||
        !Number.isFinite(sapNetAvailable) ||
        sapNetAvailable < 0 ||
        snapshotAtMs === null ||
        nowMs - snapshotAtMs > maxAgeMs
      ) {
        throw reservationLedgerError(
          'STOCK_RESERVATION_UNVERIFIABLE',
          `No se pudo verificar el saldo SAP vigente de ${row.sku} en depósito ${row.warehouse}; no se creó ninguna reserva.`,
          {
            sku: row.sku,
            warehouse: row.warehouse,
            reason: !source ? 'snapshot_missing' : 'snapshot_source_missing_or_stale',
          }
        );
      }
    }
  }
  return { enabled: true, rows, control };
}

/**
 * Applies grouped deltas after all transaction reads.  `sapDeductedApp` is
 * maintained only by the reconciliation job after it has proven which app
 * reservations are already included in SAP net availability.  This avoids
 * subtracting an SO twice while still keeping unverified entries conservative.
 *
 * @param {{tx:any, context:any, deltas:Array<{sku:string, warehouse:number, delta:number}>, sourceByKey?:Map<string, {sapNetAvailable:any}> , nowIso:string, mutation:string}} input
 */
export function applyReservationLedgerDeltas(input) {
  const { tx, context, deltas, sourceByKey, nowIso, mutation } = input;
  if (!context || !context.enabled) return;
  /** @type {Map<string, number>} */
  const grouped = new Map();
  for (const d of deltas || []) {
    const sku = String(d && d.sku ? d.sku : '')
      .toUpperCase()
      .trim();
    const warehouse = Number(d && d.warehouse);
    const delta = Number(d && d.delta);
    if (!sku || !Number.isFinite(delta) || delta === 0) continue;
    const key = keyOf(sku, warehouse);
    grouped.set(key, (grouped.get(key) || 0) + delta);
  }
  for (const [key, delta] of grouped) {
    const row = context.rows.get(key);
    if (!row) {
      throw reservationLedgerError(
        'STOCK_RESERVATION_UNVERIFIABLE',
        'Falta el saldo a actualizar.',
        {
          key,
          reason: 'ledger_row_not_read',
        }
      );
    }
    const reservedBefore = Number(row.data.reservedApp);
    const deductedBefore = Number(row.data.sapDeductedApp || 0);
    const reservedAfter = reservedBefore + delta;
    if (!Number.isFinite(reservedAfter) || reservedAfter < 0) {
      throw reservationLedgerError(
        'STOCK_RESERVATION_UNVERIFIABLE',
        `La liberación de ${row.sku} en depósito ${row.warehouse} no coincide con el saldo reservado.`,
        { sku: row.sku, warehouse: row.warehouse, reservedBefore, delta }
      );
    }
    if (delta > 0) {
      const source = sourceByKey && sourceByKey.get(key);
      const sapNetAvailable = Number(source && source.sapNetAvailable);
      const effectiveReserved = Math.max(0, reservedBefore - deductedBefore);
      if (effectiveReserved + delta > sapNetAvailable) {
        throw reservationLedgerError(
          'STOCK_RESERVATION_EXCEEDED',
          `Stock insuficiente verificado para ${row.sku} en depósito ${row.warehouse}. Disponible neto SAP=${sapNetAvailable - effectiveReserved}; solicitado=${delta}.`,
          {
            sku: row.sku,
            warehouse: row.warehouse,
            sapNetAvailable,
            reservedApp: reservedBefore,
            sapDeductedApp: deductedBefore,
            requested: delta,
          }
        );
      }
    }
    // If an old SAP-applied reservation is released without a line-level SAP
    // proof, clamping is conservative: it never invents a negative reserve.
    const deductedAfter = Math.min(deductedBefore, reservedAfter);
    tx.update(row.ref, {
      reservedApp: reservedAfter,
      sapDeductedApp: deductedAfter,
      updatedAt: nowIso,
      lastMutation: mutation,
    });
  }
}

/**
 * Convenience for ASIG release/expiry flows.  Negative deltas are safe while
 * SAP is unavailable, but still share the same ledger document with a
 * concurrent reserve so a release cannot be lost.
 *
 * @param {{tx:any, fbDb:any, deltas:Array<{sku:string, warehouse:number, delta:number}>, nowIso:string, mutation:string}} input
 */
export async function releaseReservationLedgerInTransaction(input) {
  try {
    const context = await readReservationLedgerInTransaction({
      tx: input.tx,
      fbDb: input.fbDb,
      deltas: input.deltas,
      nowMs: toMillisSafe(input.nowIso) || Date.now(),
    });
    applyReservationLedgerDeltas({
      tx: input.tx,
      context,
      deltas: input.deltas,
      nowIso: input.nowIso,
      mutation: input.mutation,
    });
    return context.enabled;
  } catch (_) {
    // A failed *release* can only leave capacity conservatively reserved; it
    // cannot create an over-assignment.  Keep the source line mutation alive
    // and let the bootstrap/reconciliation repair the ledger instead of
    // reviving an already-expired/cancelled customer reservation.
    return false;
  }
}

/**
 * Builds the only allowed input for a bootstrap/reconciliation write.  The
 * caller supplies a complete export; absent stock, missing metadata, or an
 * incomplete source produces evidence rows but no proposed mutation.
 *
 * @param {{snapshot:any, rows:Array<any>, now?:number}} input
 */
export function buildReservationLedgerReadOnlyReport(input) {
  const snapshot = input && input.snapshot;
  const rows = Array.isArray(input && input.rows) ? input.rows : [];
  const updatedAtMs = toMillisSafe(snapshot && snapshot.updatedAt);
  const raw = snapshot && snapshot.warehouseBreakdown;
  let breakdown = null;
  try {
    breakdown = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (_) {
    breakdown = null;
  }
  const complete =
    !!snapshot &&
    snapshot.source === 'SAP' &&
    snapshot.complete === true &&
    updatedAtMs !== null &&
    breakdown &&
    typeof breakdown === 'object';
  return rows.map((row) => {
    const sku = String(row && row.sku ? row.sku : '')
      .toUpperCase()
      .trim();
    const warehouse = Number(row && row.warehouse);
    const hasQty =
      complete && breakdown[sku] && Object.keys(breakdown[sku]).includes(String(warehouse));
    const sapNetAvailable = hasQty ? Number(breakdown[sku][String(warehouse)]) : Number.NaN;
    const evidenceOk = hasQty && Number.isFinite(sapNetAvailable) && sapNetAvailable >= 0;
    return {
      pedido: row && row.pedidoId ? String(row.pedidoId) : null,
      lineId: row && row.lineId != null ? String(row.lineId) : null,
      sku: sku || null,
      deposito: warehouse === 11 || warehouse === 12 ? warehouse : null,
      estadoSap: row && row.estadoSap ? String(row.estadoSap) : 'sin evidencia',
      unidadesAsignadas: Number(row && row.unidadesAsignadas) || 0,
      unidadesRespaldadas: evidenceOk ? sapNetAvailable : null,
      excedenteConfirmado: null,
      motivo: evidenceOk
        ? 'requiere conciliación FIFO completa; no se propone baja por fila aislada'
        : 'sin evidencia verificable de fuente/depósito/fecha/completitud',
      classification: evidenceOk ? 'pendiente_conciliacion' : 'sin_evidencia',
      action: 'ninguna (solo lectura)',
    };
  });
}
