import ExcelJS from 'exceljs';
import {
  STOCK_EXPORT_COLUMNS,
  type StockExportRow,
} from '@shimano/shared';

/**
 * R20 Frente C §11 — Stock XLSX REAL OpenXML.
 *
 * Reemplaza el stub TSV-wrapped de R18 por un Workbook OpenXML binario.
 *
 * Reglas (R20 §11):
 *   - Content-Type `application/vnd.openxmlformats-...spreadsheetml.sheet`.
 *   - Workbook debe cargar con `new ExcelJS.Workbook().xlsx.load(buffer)`.
 *   - Hoja "Stock". Cell A1 = 'sku' (primera columna canonica).
 *   - Columnas identicas en orden a `STOCK_EXPORT_COLUMNS`.
 *   - Header en bold, freeze pane row 1.
 */

export interface GenerateStockXlsxInput {
  readonly rows: ReadonlyArray<StockExportRow>;
  readonly sheetName?: string;
}

export interface GeneratedStockXlsx {
  readonly buffer: Buffer;
  readonly rowCount: number;
  readonly byteLength: number;
  readonly sheetName: string;
  readonly columns: ReadonlyArray<string>;
}

export async function generateStockXlsx(
  input: GenerateStockXlsxInput,
): Promise<GeneratedStockXlsx> {
  const sheetName = input.sheetName ?? 'Stock';
  const wb = new ExcelJS.Workbook();
  wb.creator = 'shimano-app-vendedores';
  wb.created = new Date();
  wb.modified = new Date();

  const ws = wb.addWorksheet(sheetName, {
    properties: { defaultColWidth: 16 },
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  ws.columns = STOCK_EXPORT_COLUMNS.map((name) => ({
    header: name,
    key: name,
    width: columnWidthFor(name),
  }));

  const header = ws.getRow(1);
  header.font = { bold: true };
  header.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE0E0E0' },
  };
  header.alignment = { vertical: 'middle', horizontal: 'left' };

  for (const r of input.rows) {
    ws.addRow({
      sku: r.sku,
      deposito: r.deposito,
      libre: r.libre,
      reservado: r.reservado,
      libre_transito: r.libre_transito,
      as_of: r.as_of,
    });
  }

  const arrayBuf = (await wb.xlsx.writeBuffer()) as ArrayBuffer | Uint8Array;
  const buf: Buffer =
    arrayBuf instanceof Uint8Array
      ? Buffer.from(arrayBuf.buffer, arrayBuf.byteOffset, arrayBuf.byteLength)
      : Buffer.from(arrayBuf);

  return {
    buffer: buf,
    rowCount: input.rows.length,
    byteLength: buf.byteLength,
    sheetName,
    columns: STOCK_EXPORT_COLUMNS,
  };
}

function columnWidthFor(name: string): number {
  switch (name) {
    case 'sku':
      return 20;
    case 'deposito':
      return 12;
    case 'libre':
    case 'reservado':
    case 'libre_transito':
      return 14;
    case 'as_of':
      return 24;
    default:
      return 16;
  }
}
