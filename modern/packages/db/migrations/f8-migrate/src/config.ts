/**
 * F8 migrate CLI config.
 * R14 §12 + R17 §10: dry-run por default; prod requiere flags explicitas.
 * Nuevas R17 §10:
 *   --resume-run=<uuid>      reanuda un run previo (salta colecciones ok).
 *   --rollback-run=<uuid>    elimina filas insertadas por ese run_id.
 *   --pg-url=<...>           pg connection URI (default env POSTGRES_*).
 */

export type Source = 'fixtures' | 'firestore' | 'emulator';
export type Mode = 'dry-run' | 'commit';

export interface Config {
  source: Source;
  mode: Mode;
  /** Firestore project id (solo si source=firestore o emulator). */
  project: string | null;
  /** Lista de collections a migrar; null = todas. */
  only: string[] | null;
  /** Flag para habilitar run contra prod. */
  yesIAmSure: boolean;
  /** Referencia al ticket/autorizacion que habilita prod. */
  authorizedBy: string | null;
  /** Threshold (0..1) de ERROR/total que aborta la migracion. */
  errorAbortThreshold: number;
  /** Resume: reanudar un run previo (lee migration_log, skip ok). */
  resumeRunId: string | null;
  /** Rollback: borra filas insertadas por ese run_id. */
  rollbackRunId: string | null;
  /** Connection string PG. Si es null, lee env. */
  pgUrl: string | null;
}

export function parseArgs(argv: readonly string[]): Config {
  const cfg: Config = {
    source: 'fixtures',
    mode: 'dry-run',
    project: null,
    only: null,
    yesIAmSure: false,
    authorizedBy: null,
    errorAbortThreshold: 0.01,
    resumeRunId: null,
    rollbackRunId: null,
    pgUrl: null,
  };

  for (const raw of argv) {
    if (raw === '--commit') cfg.mode = 'commit';
    else if (raw === '--dry-run') cfg.mode = 'dry-run';
    else if (raw === '--yes-i-am-sure') cfg.yesIAmSure = true;
    else if (raw.startsWith('--source=')) {
      const v = raw.slice('--source='.length);
      if (v !== 'fixtures' && v !== 'firestore' && v !== 'emulator') {
        throw new Error(`--source invalido: ${v}`);
      }
      cfg.source = v as Source;
    } else if (raw.startsWith('--project=')) {
      cfg.project = raw.slice('--project='.length);
    } else if (raw.startsWith('--only=')) {
      cfg.only = raw.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (raw.startsWith('--authorized-by=')) {
      cfg.authorizedBy = raw.slice('--authorized-by='.length);
    } else if (raw.startsWith('--error-threshold=')) {
      const v = Number(raw.slice('--error-threshold='.length));
      if (!Number.isFinite(v) || v < 0 || v > 1) {
        throw new Error('--error-threshold fuera de [0,1]');
      }
      cfg.errorAbortThreshold = v;
    } else if (raw.startsWith('--resume-run=')) {
      cfg.resumeRunId = raw.slice('--resume-run='.length);
    } else if (raw.startsWith('--rollback-run=')) {
      cfg.rollbackRunId = raw.slice('--rollback-run='.length);
    } else if (raw.startsWith('--pg-url=')) {
      cfg.pgUrl = raw.slice('--pg-url='.length);
    }
  }

  // Guards R14 §12 + R17 §10.
  if (cfg.source === 'firestore' && !cfg.project) {
    throw new Error('--project=<id> requerido cuando --source=firestore');
  }
  if (cfg.mode === 'commit' && cfg.source === 'firestore' && isProdLikeProject(cfg.project)) {
    if (!cfg.yesIAmSure || !cfg.authorizedBy) {
      throw new Error(
        'Prod run contra Firestore requiere --yes-i-am-sure --authorized-by=<ticket>. Ver F8_MIGRACION_DATOS_DISENO.md §14.',
      );
    }
  }
  if (cfg.rollbackRunId && cfg.mode === 'dry-run') {
    throw new Error('--rollback-run requiere --commit.');
  }
  if (cfg.resumeRunId && !isUuid(cfg.resumeRunId)) {
    throw new Error('--resume-run debe ser UUID.');
  }
  if (cfg.rollbackRunId && !isUuid(cfg.rollbackRunId)) {
    throw new Error('--rollback-run debe ser UUID.');
  }

  return cfg;
}

function isProdLikeProject(project: string | null): boolean {
  if (!project) return false;
  const s = project.toLowerCase();
  return !s.includes('staging') && !s.includes('dev') && !s.includes('test');
}

function isUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);
}
