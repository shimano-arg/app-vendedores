// @ts-check
/**
 * Sync test: src/pure/backorder-carga.js y functions/core/backorder-carga.js
 * deben ser byte-exact (§57).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const leer = (/** @type {string} */ base) =>
  readFileSync(
    join(ROOT, base, base === 'src/pure' ? 'backorder-carga.js' : 'backorder-carga.js'),
    'utf8'
  ).replace(/\r\n/g, '\n');

describe('backorder-carga: pure vs espejo', () => {
  it('src/pure/backorder-carga.js === functions/core/backorder-carga.js (byte-exact)', () => {
    expect(leer('src/pure')).toBe(leer('functions/core'));
  });
  it('ambos exportan la API', () => {
    for (const base of ['src/pure', 'functions/core']) {
      const src = leer(base);
      for (const fn of [
        'normSku',
        'sueltasDe',
        'marcaVigente',
        'calcularFilas',
        'resolver',
        'bajarLineas',
        'repartirEntrega',
      ]) {
        expect(src).toMatch(new RegExp(`export function ${fn}\\b`));
      }
    }
  });
});
