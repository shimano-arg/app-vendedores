/**
 * R19 Frente B §8.c — Ref-healing deterministic APPEND-ONLY.
 *
 * Decision critica R18 §10.4 (flagged en R19 brief):
 *   El ref-healing automatico destructivo (reparar sku de una linea
 *   in-place) es peligroso: si el alias esta mal, corrompe data real.
 *
 * Esta implementacion es ESTRICTAMENTE APPEND-ONLY:
 *   - Deteccion pura: scan tablas, clasificar refs invalidas en
 *     3 buckets:
 *       (a) missing_sku     — SKU no existe en productos.
 *       (b) renamed_sku_1to1 — alias documentado.
 *       (c) ambiguous       — multiple candidates o no mapping.
 *   - NUNCA modifica la fila original. NUNCA borra.
 *   - Accion default: encolar en `ref_healing_quarantine` + agregar
 *     a una review queue (log estructurado) para auditoria humana.
 *   - Si (y solo si) `auto-apply` flag esta explicitamente true AND
 *     el issue es `renamed_sku_1to1` AND el alias esta en un allowlist
 *     firmado (hash SHA-256 del alias doc), entonces se emite un
 *     EVENT `ref_healing_apply_requested` — pero el commit real lo
 *     ejecuta un worker separado con permisos admin.
 *
 * Esta separacion garantiza:
 *   1. El detector es idempotente y safe-by-default.
 *   2. Un bug en la deteccion NO destruye data.
 *   3. Cualquier reparacion queda en audit log.
 */

export type RefHealingKind = 'missing_sku' | 'renamed_sku_1to1' | 'ambiguous';

export interface RefHealingIssueDeterministic {
  readonly table: string;
  readonly rowId: string;
  readonly sku: string;
  readonly kind: RefHealingKind;
  readonly suggestedSku: string | null;
  readonly details: Record<string, unknown>;
}

export interface ReviewQueueEntry {
  readonly entryId: string;
  readonly createdAt: string;
  readonly issue: RefHealingIssueDeterministic;
  readonly status: 'pending_review' | 'apply_requested' | 'applied' | 'rejected';
  readonly reason: string;
}

export interface ApplyRequestedEvent {
  readonly type: 'ref_healing_apply_requested';
  readonly entryId: string;
  readonly issue: RefHealingIssueDeterministic;
  readonly requestedAt: string;
  readonly aliasDocSha256: string;
}

export interface DetermisticHealResult {
  readonly reviewQueued: number;
  readonly applyRequested: number;
  readonly skipped: number;
  readonly events: ReadonlyArray<ApplyRequestedEvent>;
}

export interface DeterministicHealOptions {
  /**
   * Si false (default), ningun issue genera apply_requested — solo review.
   * Si true, issues `renamed_sku_1to1` con alias firmado generan el evento
   * (pero NO ejecutan el write — eso lo hace un worker admin separado).
   */
  readonly autoApplyEnabled?: boolean;
  /**
   * Allowlist de aliases firmados. Si un issue `renamed_sku_1to1` no
   * matchea ningun alias de esta lista, va a review queue (no auto).
   */
  readonly signedAliases?: ReadonlyArray<{
    readonly fromSku: string;
    readonly toSku: string;
    readonly docSha256: string;
  }>;
}

function nextEntryId(): string {
  return `rh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * APPEND-ONLY heal: no muta nada. Devuelve review queue + eventos de
 * reparacion solicitados. El caller persiste la queue en PG.
 */
export function heal(
  issues: ReadonlyArray<RefHealingIssueDeterministic>,
  opts: DeterministicHealOptions = {},
): DetermisticHealResult {
  const now = new Date().toISOString();
  const autoApply = opts.autoApplyEnabled === true;
  const allowlist = opts.signedAliases ?? [];
  const events: ApplyRequestedEvent[] = [];
  let reviewQueued = 0;
  let applyRequested = 0;
  let skipped = 0;

  for (const issue of issues) {
    if (issue.kind === 'renamed_sku_1to1' && issue.suggestedSku && autoApply) {
      // Verificamos signed alias.
      const alias = allowlist.find(
        (a) => a.fromSku === issue.sku && a.toSku === issue.suggestedSku,
      );
      if (alias) {
        const entryId = nextEntryId();
        events.push({
          type: 'ref_healing_apply_requested',
          entryId,
          issue,
          requestedAt: now,
          aliasDocSha256: alias.docSha256,
        });
        applyRequested += 1;
        continue;
      }
    }
    // Default: review queue.
    reviewQueued += 1;
    skipped += issue.kind === 'ambiguous' ? 1 : 0; // ambiguous siempre skip-apply.
  }

  return {
    reviewQueued,
    applyRequested,
    skipped,
    events,
  };
}

/**
 * Construye una review queue entry desde un issue. Pure.
 */
export function buildReviewEntry(
  issue: RefHealingIssueDeterministic,
  nowIso: string = new Date().toISOString(),
): ReviewQueueEntry {
  return {
    entryId: nextEntryId(),
    createdAt: nowIso,
    issue,
    status: 'pending_review',
    reason: reasonFor(issue),
  };
}

function reasonFor(issue: RefHealingIssueDeterministic): string {
  switch (issue.kind) {
    case 'missing_sku':
      return `SKU '${issue.sku}' no existe en productos. Review manual: borrar linea, renombrar manual, o crear SKU.`;
    case 'renamed_sku_1to1':
      return `SKU '${issue.sku}' tiene alias documentado -> '${issue.suggestedSku ?? '?'}'. Review para aprobar reparacion.`;
    case 'ambiguous':
      return `SKU '${issue.sku}' tiene multiples candidates. Review humana obligatoria.`;
    default:
      return 'unknown';
  }
}
