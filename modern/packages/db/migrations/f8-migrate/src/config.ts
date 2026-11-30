/**
 * F8 migrate CLI config.
 * R14 §12: dry-run por default; prod requiere flags explicitas.
 */

export type Source = 'fixtures' | 'firestore';
export type Mode = 'dry-run' | 'commit';

export interface Config {
  source: Source;
  mode: Mode;
  /** Firestore project id (solo si source=firestore). */
  project: string | null;
  /** Lista de collections a migrar; null = todas. */
  only: string[] | null;
  /** Flag para habilitar run contra prod. */
  yesIAmSure: boolean;
  /** Referencia al ticket/autorizacion que habilita prod. */
  authorizedBy: string | null;
  /** Threshold (0..1) de ERROR/total que aborta la migracion. */
  errorAbortThreshold: number;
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
  };

  for (const raw of argv) {
    if (raw === '--commit') cfg.mode = 'commit';
    else if (raw === '--dry-run') cfg.mode = 'dry-run';
    else if (raw === '--yes-i-am-sure') cfg.yesIAmSure = true;
    else if (raw.startsWith('--source=')) {
      const v = raw.slice('--source='.length);
      if (v !== 'fixtures' && v !== 'firestore') {
        throw new Error(`--source invalido: ${v}`);
      }
      cfg.source = v;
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
    }
  }

  // Guards R14 §12.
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

  return cfg;
}

/**
 * Heuristic: project ids que pintan a prod. Mejorar en segunda ola con lista blanca por env.
 */
function isProdLikeProject(project: string | null): boolean {
  if (!project) return false;
  const s = project.toLowerCase();
  return !s.includes('staging') && !s.includes('dev') && !s.includes('test');
}
