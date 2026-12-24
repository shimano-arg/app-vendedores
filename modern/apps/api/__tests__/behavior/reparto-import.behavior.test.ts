import { describe, it, expect } from 'vitest';
import {
  parseCsv,
  validateImport,
  createRepartoImportRepository,
} from '../../src/repositories/reparto-import.repository';

/**
 * R18 §10.5 — Reparto import. Tests comportamiento.
 *
 * Seguridad:
 *   - NO usamos SheetJS xlsx. CSV parser auditable in-house.
 *   - Rechaza duplicados, headers faltantes, cantidades <= 0, etc.
 */

describe('parseCsv (R18 §10.5)', () => {
  it('parsea headers + 1 fila', () => {
    const rows = parseCsv('sku,cantidad,destino,observacion\nSKU-1,10,DEP-12,nota');
    expect(rows.length).toBe(2);
    expect(rows[0]).toEqual(['sku', 'cantidad', 'destino', 'observacion']);
    expect(rows[1]).toEqual(['SKU-1', '10', 'DEP-12', 'nota']);
  });

  it('soporta quotes dobles', () => {
    const rows = parseCsv('a,b\n"con, coma","con ""quote"""');
    expect(rows[1]).toEqual(['con, coma', 'con "quote"']);
  });

  it('CRLF funciona igual que LF', () => {
    const rows = parseCsv('a,b\r\nx,y\r\n');
    expect(rows.length).toBe(2);
  });
});

describe('validateImport (R18 §10.5)', () => {
  it('headers faltantes -> error', () => {
    const r = validateImport('sku,cantidad\nSKU-1,5');
    expect(r.errors.length).toBeGreaterThan(0);
    expect(r.errors[0]!.message).toContain('missing_header');
  });

  it('fila valida pasa', () => {
    const r = validateImport('sku,cantidad,destino,observacion\nSKU-1,10,DEP-12,nota');
    expect(r.rowsAccepted).toBe(1);
    expect(r.rowsRejected).toBe(0);
    expect(r.errors.length).toBe(0);
    expect(r.rows[0]!.sku).toBe('SKU-1');
    expect(r.rows[0]!.cantidad).toBe(10);
  });

  it('cantidad negativa -> rechaza', () => {
    const r = validateImport('sku,cantidad,destino,observacion\nSKU-1,-5,DEP-12,');
    expect(r.rowsAccepted).toBe(0);
    expect(r.errors.find((e) => e.field === 'cantidad')).toBeDefined();
  });

  it('cantidad 0 -> rechaza', () => {
    const r = validateImport('sku,cantidad,destino,observacion\nSKU-1,0,DEP-12,');
    expect(r.rowsAccepted).toBe(0);
  });

  it('cantidad no entera -> rechaza', () => {
    const r = validateImport('sku,cantidad,destino,observacion\nSKU-1,10.5,DEP-12,');
    expect(r.rowsAccepted).toBe(0);
  });

  it('duplicados misma SKU -> rechaza segunda', () => {
    const r = validateImport(
      'sku,cantidad,destino,observacion\nSKU-1,10,DEP-12,\nSKU-1,5,DEP-11,',
    );
    expect(r.rowsAccepted).toBe(1);
    expect(r.errors.find((e) => e.message.includes('duplicate_sku'))).toBeDefined();
  });

  it('sku vacio -> rechaza', () => {
    const r = validateImport('sku,cantidad,destino,observacion\n,10,DEP-12,');
    expect(r.rowsAccepted).toBe(0);
  });

  it('destino vacio -> rechaza', () => {
    const r = validateImport('sku,cantidad,destino,observacion\nSKU-1,10,,');
    expect(r.rowsAccepted).toBe(0);
  });

  it('observacion opcional y vacia es valida', () => {
    const r = validateImport('sku,cantidad,destino,observacion\nSKU-1,10,DEP-12,');
    expect(r.rowsAccepted).toBe(1);
    expect(r.rows[0]!.observacion).toBeNull();
  });

  it('observacion > 200 chars -> rechaza', () => {
    const long = 'x'.repeat(201);
    const r = validateImport(`sku,cantidad,destino,observacion\nSKU-1,10,DEP-12,${long}`);
    expect(r.rowsAccepted).toBe(0);
  });

  it('headers en MAYUSCULAS funcionan (case insensitive)', () => {
    const r = validateImport('SKU,CANTIDAD,DESTINO,OBSERVACION\nX,1,D,');
    expect(r.rowsAccepted).toBe(1);
  });
});

describe('createRepartoImportRepository (R18 §10.5)', () => {
  it('importFromCsv devuelve summary sin persistir en fixture-mode', async () => {
    const repo = createRepartoImportRepository();
    const r = await repo.importFromCsv('sku,cantidad,destino,observacion\nSKU-1,10,DEP-12,');
    expect(r.rowsAccepted).toBe(1);
    expect(r.persisted).toBe(false);
    expect(r.errors.length).toBe(0);
  });

  it('validateExternalRefs reporta SKU desconocido', async () => {
    const repo = createRepartoImportRepository({
      skuExists: (sku: string) => sku === 'SKU-OK',
    });
    const r = await repo.importFromCsv(
      'sku,cantidad,destino,observacion\nSKU-1,10,DEP-12,\nSKU-OK,5,DEP-11,',
    );
    expect(r.errors.some((e) => e.message.includes('unknown_sku:SKU-1'))).toBe(true);
    expect(r.rowsAccepted).toBe(0);
  });

  it('validateExternalRefs reporta destino desconocido', async () => {
    const repo = createRepartoImportRepository({
      depositoExists: (c: string) => c === 'DEP-12',
    });
    const r = await repo.importFromCsv(
      'sku,cantidad,destino,observacion\nSKU-1,10,DEP-XX,\nSKU-2,5,DEP-12,',
    );
    expect(r.errors.some((e) => e.message.includes('unknown_destino:DEP-XX'))).toBe(true);
  });

  it('acepta multiples filas validas', async () => {
    const repo = createRepartoImportRepository();
    const csv = [
      'sku,cantidad,destino,observacion',
      'SKU-1,10,DEP-12,nota1',
      'SKU-2,20,DEP-11,nota2',
      'SKU-3,30,DEP-12,',
    ].join('\n');
    const r = await repo.importFromCsv(csv);
    expect(r.rowsAccepted).toBe(3);
    expect(r.errors.length).toBe(0);
  });
});
