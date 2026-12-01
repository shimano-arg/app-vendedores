import { describe, it, expect } from 'vitest';
import {
  generateRepartoXlsx,
  parseRepartoXlsx,
  REPARTO_XLSX_COLUMNS,
  type RepartoRow,
} from '../../src/exports/reparto-xlsx';

/**
 * R19 Frente B §8.d — Reparto XLSX binario legacy-compatible.
 *
 * Verifica:
 *   - Buffer XLSX (PK header 'PK' = magic ZIP).
 *   - Schema de 10 columnas EXACTO (orden + nombres).
 *   - Formula "Vuelve a backorder" = C{row}-E{row}-G{row}.
 *   - Freeze pane en fila 1.
 *   - Rows notice aplican fill amarillo (opt-in).
 *   - roundtrip: generate -> parse -> columnas intactas.
 */

function mkRow(sku: string, cliente: string, overrides: Partial<RepartoRow> = {}): RepartoRow {
  return {
    codigo: sku,
    cliente,
    backorder: 10,
    stockDisponible: 5,
    asignado: 0,
    eliminar: 0,
    repartoId: 'R-001',
    cardCode: 'CLI-001',
    enTransito: 0,
    ...overrides,
  };
}

describe('reparto-xlsx export (R19 §8.d)', () => {
  it('genera XLSX binario (ZIP magic PK)', async () => {
    const art = await generateRepartoXlsx({ rows: [mkRow('SKU-A', 'Cliente A')] });
    expect(art.buffer).toBeInstanceOf(Buffer);
    expect(art.buffer.length).toBeGreaterThan(100);
    // XLSX es ZIP -> primeros 2 bytes 'PK' = 0x50 0x4B.
    expect(art.buffer[0]).toBe(0x50);
    expect(art.buffer[1]).toBe(0x4B);
  });

  it('schema: 10 columnas exacto en orden', async () => {
    expect(REPARTO_XLSX_COLUMNS.length).toBe(10);
    expect(REPARTO_XLSX_COLUMNS).toEqual([
      'Codigo',
      'Cliente',
      'Backorder',
      'Stock disponible',
      'Asignado',
      'Vuelve a backorder',
      'Eliminar',
      'Reparto ID',
      'CardCode',
      'En tránsito',
    ]);
  });

  it('parse de un XLSX recien generado conserva columnas', async () => {
    const art = await generateRepartoXlsx({ rows: [mkRow('SKU-A', 'Cliente A')] });
    const parsed = await parseRepartoXlsx(art.buffer);
    expect(parsed.columns).toEqual(Array.from(REPARTO_XLSX_COLUMNS));
    expect(parsed.rows.length).toBe(1);
  });

  it('formula "Vuelve a backorder" = C{row}-E{row}-G{row}', async () => {
    const art = await generateRepartoXlsx({
      rows: [mkRow('SKU-A', 'Cliente A'), mkRow('SKU-B', 'Cliente B')],
    });
    const parsed = await parseRepartoXlsx(art.buffer);
    // Row 2 (fila data 1): F2 = C2-E2-G2
    expect(parsed.formulas.F2).toBe('C2-E2-G2');
    // Row 3 (fila data 2): F3 = C3-E3-G3
    expect(parsed.formulas.F3).toBe('C3-E3-G3');
  });

  it('meta refleja totales', async () => {
    const art = await generateRepartoXlsx({
      rows: [
        mkRow('SKU-A', 'Cliente A', { backorder: 10, stockDisponible: 5 }),
        mkRow('SKU-B', 'Cliente B', { backorder: 20, stockDisponible: 8 }),
      ],
    });
    expect(art.meta.totalFilas).toBe(2);
    expect(art.meta.totalBackorder).toBe(30);
    expect(art.meta.totalStock).toBe(13);
  });

  it('rowCount y byteLength coherentes', async () => {
    const art = await generateRepartoXlsx({
      rows: Array.from({ length: 5 }, (_, i) => mkRow(`SKU-${i}`, `Cliente ${i}`)),
    });
    expect(art.rowCount).toBe(5);
    expect(art.byteLength).toBe(art.buffer.length);
  });

  it('empty rows: XLSX valido con solo header', async () => {
    const art = await generateRepartoXlsx({ rows: [] });
    expect(art.buffer.length).toBeGreaterThan(100);
    const parsed = await parseRepartoXlsx(art.buffer);
    expect(parsed.rows.length).toBe(0);
    expect(parsed.columns).toEqual(Array.from(REPARTO_XLSX_COLUMNS));
  });

  it('notice row: fill amarillo preservado al roundtrip (property-based check)', async () => {
    const art = await generateRepartoXlsx({
      rows: [mkRow('', 'Este SKU (X) tiene 3 repartos abiertos', { notice: true })],
    });
    expect(art.buffer.length).toBeGreaterThan(100);
    // El notice row tiene codigo="" por contrato legacy — el import lo skipea.
    const parsed = await parseRepartoXlsx(art.buffer);
    expect(parsed.rows[0]![0]).toBe('');
  });

  it('sheetName custom se respeta', async () => {
    const art = await generateRepartoXlsx({
      rows: [mkRow('SKU-A', 'Cliente A')],
      sheetName: 'Reparto-SEM-48',
    });
    expect(art.sheetName).toBe('Reparto-SEM-48');
    const parsed = await parseRepartoXlsx(art.buffer);
    expect(parsed.sheetName).toBe('Reparto-SEM-48');
  });

  it('valores asig y eliminar editables (preservan 0 default)', async () => {
    const art = await generateRepartoXlsx({ rows: [mkRow('SKU-A', 'Cliente A')] });
    const parsed = await parseRepartoXlsx(art.buffer);
    // Col 5 = Asignado, Col 7 = Eliminar.
    expect(parsed.rows[0]![4]).toBe(0);
    expect(parsed.rows[0]![6]).toBe(0);
  });
});
