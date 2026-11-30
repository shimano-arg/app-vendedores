// @ts-check
/**
 * waitlist-query-builder.js — R10 §11 Opt 8 (2026-11-30).
 *
 * Prototipo aislado para filtrar docs cerrados de `revision_waitlist`
 * server-side via `.where('closedAt', '==', null)` en vez de bajar la
 * coleccion entera y filtrar en cliente.
 *
 * Reporte base: FIRESTORE_OPT_2_4_5_8_ANALISIS_R8.md. Ahorro estimado
 * ~200-300k reads/dia (~USD 5-8/mes) cuando ~50% de los docs quedan
 * cerrados (stage='consumed' o closedAt!=null).
 *
 * Feature flag: `window.__phase0.featureFlags.waitlist_closed_filter`.
 * Por default `false` (comportamiento legacy, sin where). Se activa
 * manualmente desde la consola post-backfill del campo closedAt en los
 * docs legacy pre-v1027.
 *
 * Precondicion para activar: todos los docs deben tener `closedAt`
 * explicito (puede ser `null` para abiertos, o un timestamp/ISO string
 * para cerrados). Ver scripts/firestore_waitlist_closedat_backfill.py.
 *
 * Defense-in-depth: el callback del listener en index.html mantiene el
 * filtro cliente-side (`shouldIncludeWaitlistDoc` chequea stage y
 * closedAt). Asi, si el flag esta on y hay docs con closedAt=null pero
 * stage='consumed', el cliente los descarta igual.
 */

/**
 * Nombre del flag en `window.__phase0.featureFlags`.
 */
export const WAITLIST_CLOSED_FILTER_FLAG = 'waitlist_closed_filter';

/**
 * Lee el flag del namespace phase0. Puro: recibe el objeto phase0 (no
 * toca window globalmente — asi testeable sin globals).
 *
 * @param {object | null | undefined} phase0 — tipicamente `window.__phase0`.
 * @returns {boolean} true si el flag esta explicitamente `true`.
 */
export function isWaitlistClosedFilterEnabled(phase0) {
  if (!phase0 || typeof phase0 !== 'object') return false;
  const flags = /** @type {any} */ (phase0).featureFlags;
  if (!flags || typeof flags !== 'object') return false;
  const v = flags[WAITLIST_CLOSED_FILTER_FLAG];
  return v === true;
}

/**
 * Construye la query de `revision_waitlist` segun el flag.
 *
 * - Flag OFF (default) → `collection(revision_waitlist).orderBy(createdAt, asc)`.
 * - Flag ON → `collection(revision_waitlist).where(closedAt,==,null).orderBy(createdAt, asc)`.
 *
 * Firestore permite combinar `where('closedAt','==',null)` con
 * `orderBy('createdAt','asc')` sin indice compuesto adicional (igualdad
 * sobre campo + orderBy sobre otro campo requiere indice; ver nota
 * abajo en el plan de rollout).
 *
 * @param {{ collection: (p: string) => any } | null | undefined} fbDb
 * @param {{ useServerFilter?: boolean }} [opts]
 * @returns {any} query/ref de firestore, o `null` si fbDb no es valido.
 */
export function buildWaitlistQuery(fbDb, opts) {
  if (!fbDb || typeof fbDb.collection !== 'function') return null;
  const useServerFilter = !!(opts && opts.useServerFilter);
  const col = fbDb.collection('revision_waitlist');
  if (useServerFilter) {
    return col.where('closedAt', '==', null).orderBy('createdAt', 'asc');
  }
  return col.orderBy('createdAt', 'asc');
}

/**
 * Helper para comparacion shadow: dado un array de docs (post-snapshot),
 * aplica el filtro cliente-side canonico. Util para tests + instrumentacion
 * de shadow verify (compara resultado con flag on vs off).
 *
 * @param {Array<{ data: Record<string, any>, id: string }>} docs
 * @param {(data: any) => boolean} includeFn — tipicamente shouldIncludeWaitlistDoc.
 * @returns {Array<{ id: string, data: Record<string, any> }>}
 */
export function applyClientFilter(docs, includeFn) {
  if (!Array.isArray(docs)) return [];
  if (typeof includeFn !== 'function') return docs.slice();
  return docs.filter((d) => d && d.data && includeFn(d.data));
}
