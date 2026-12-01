import ExcelJS from 'exceljs';
import { STOCK_EXPORT_COLUMNS } from '@shimano/shared';

/**
 * R20 Frente F §G8 — Stock XLSX binario OpenXML real.
 *
 * Reemplaza el stub TSV por workbook ExcelJS real.
 *
 * Contrato:
 *   - Mismas columnas que CSV (invariante): las 6 de `STOCK_EXPORT_COLUMNS`.
 *   - Numeric para libre / reservado / libre_transito.
 *   - String para sku / deposito / as_of.
 */

const NUMERIC_COLUMNS = new Set<string>(['libre', 'reservado', 'libre_transito']);

export async function generateStockXlsx(
  tuples: ReadonlyArray<ReadonlyArray<unknown>>,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'shimano-app-vendedores';
  wb.created = new Date();
  wb.modified = new Date();

  const ws = wb.addWorksheet('Stock', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  ws.columns = STOCK_EXPORT_COLUMNS.map((name) => ({
    header: name,
    key: name,
    width: widthFor(name),
  }));

  const header = ws.getRow(1);
  header.font = { bold: true };
  header.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE0E0E0' },
  };

  for (const t of tuples) {
    ws.addRow(
      STOCK_EXPORT_COLUMNS.map((name, idx) => {
        const v = t[idx];
        if (v === null || v === undefined) return null;
        if (NUMERIC_COLUMNS.has(name)) {
          const n = typeof v === 'number' ? v : Number(v);
          return Number.isFinite(n) ? n : null;
        }
        return typeof v === 'string' ? v : String(v);
      }),
    );
  }

  const arrayBuf = (await wb.xlsx.writeBuffer()) as ArrayBuffer | Uint8Array;
  const buf: Buffer =
    arrayBuf instanceof Uint8Array
      ? Buffer.from(arrayBuf.buffer, arrayBuf.byteOffset, arrayBuf.byteLength)
      : Buffer.from(arrayBuf);
  return buf;
}

function widthFor(name: string): number {
  switch (name) {
    case 'sku':
      return 18;
    case 'deposito':
      return 10;
    case 'libre':
    case 'reservado':
    case 'libre_transito':
      return 14;
    case 'as_of':
      return 22;
    default:
      return 14;
  }
}
