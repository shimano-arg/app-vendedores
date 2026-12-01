/**
 * Quarantine manager.
 *
 * R17 §10: registros rechazados no se descartan silenciosamente.
 * Se acumulan en memoria durante el transform y se flushean a la
 * tabla migration_quarantine al cerrar la coleccion.
 */

export type ReasonCode =
  | 'zod_invalid'
  | 'fk_vendedor_missing'
  | 'fk_cliente_missing'
  | 'fk_forecast_run_missing'
  | 'fk_buyer_stats_missing'
  | 'fk_buyer_window_missing'
  | 'fk_visit_missing'
  | 'fk_cliente_optional_missing'
  | 'dedup_loser'
  | 'dup_natural_key'
  | 'event_too_old'
  | 'unknown_shape'
  | 'rollback_conflict'
  | 'other';

export interface QuarantineRow {
  runId: string;
  sourceSystem: 'firestore' | 'fixtures' | 'emulator';
  entity: string;
  sourceDocId: string | null;
  reasonCode: ReasonCode;
  reasonDetail: string | null;
  rawJson: unknown;
}

export interface QuarantineWriter {
  flush(rows: QuarantineRow[]): Promise<void>;
}

/**
 * In-memory accumulator. Los transformers pushean sin importar commit
 * mode; el caller decide si flushear al writer real o solo loggear.
 */
export class QuarantineBucket {
  private readonly rows: QuarantineRow[] = [];

  push(row: QuarantineRow): void {
    this.rows.push(row);
  }

  get all(): readonly QuarantineRow[] {
    return this.rows;
  }

  countByReason(reason: ReasonCode): number {
    return this.rows.filter((r) => r.reasonCode === reason).length;
  }

  countByEntity(entity: string): number {
    return this.rows.filter((r) => r.entity === entity).length;
  }
}
