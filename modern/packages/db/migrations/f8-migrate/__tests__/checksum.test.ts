import { describe, expect, it } from 'vitest';
import { checksumRecords } from '../src/checksum.js';

describe('checksum.ts', () => {
  it('deterministico respecto al orden del input', () => {
    const a = [
      { sku: 'A', nombre: 'alpha', precio: 10 },
      { sku: 'B', nombre: 'beta', precio: 20 },
    ];
    const b = [
      { sku: 'B', nombre: 'beta', precio: 20 },
      { sku: 'A', nombre: 'alpha', precio: 10 },
    ];
    expect(checksumRecords(a, ['sku', 'nombre', 'precio'])).toBe(
      checksumRecords(b, ['sku', 'nombre', 'precio']),
    );
  });

  it('cambia si cambia un campo', () => {
    const a = [{ sku: 'A', nombre: 'alpha' }];
    const b = [{ sku: 'A', nombre: 'alpha-mod' }];
    expect(checksumRecords(a, ['sku', 'nombre'])).not.toBe(
      checksumRecords(b, ['sku', 'nombre']),
    );
  });

  it('maneja nulls y tipos mixtos', () => {
    const a = [{ sku: 'A', activo: true, moneda: null }];
    const h1 = checksumRecords(a, ['sku', 'activo', 'moneda']);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });
});
