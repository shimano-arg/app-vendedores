/**
 * SHA256 checksum helpers para reconciliacion F8.
 * Pure: solo depende de node:crypto.
 */

import { createHash } from 'node:crypto';

/**
 * Checksum sobre un array de records.
 * Para cada record: serializa los keyFields en orden alfabetico con '|' separador.
 * Luego ordena las tuplas resultantes y hashea.
 * Determinista para el mismo input independientemente del orden original.
 */
export function checksumRecords<T extends Record<string, unknown>>(
  records: readonly T[],
  keyFields: readonly string[],
): string {
  const tuples = records.map((rec) => keyFields.map((k) => safeStr(rec[k])).join('|'));
  tuples.sort();
  const hash = createHash('sha256');
  for (const t of tuples) {
    hash.update(t);
    hash.update('\n');
  }
  return hash.digest('hex');
}

function safeStr(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
}
