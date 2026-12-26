import type { DocCartera } from './tipos';

/** 3 horas de diferencia con UTC (Argentina no cambia la hora) + 4 de la mañana. */
const DESFASE_MS = 7 * 3_600_000;

/** Fecha (YYYY-MM-DD) de la última foto que ya debería existir: antes de las 4 rige la de ayer. */
export function fotoEsperada(ahora: Date): string {
  return new Date(ahora.getTime() - DESFASE_MS).toISOString().slice(0, 10);
}

/**
 * ¿Sirve esta copia sin volver a pedirla?
 * @param minima `feature_flags.cartera_foto_minima` (ISO): descarta fotos anteriores a ese momento.
 */
export function esFotoVigente(
  doc: Pick<DocCartera, 'snapshotDate' | 'snapshotAt'>,
  ahora: Date,
  minima?: unknown
): boolean {
  if (!(doc.snapshotDate >= fotoEsperada(ahora))) return false;
  const corte = typeof minima === 'string' ? Date.parse(minima) : Number.NaN;
  return Number.isNaN(corte) || Date.parse(doc.snapshotAt) >= corte;
}
