import ExcelJS from 'exceljs';

/**
 * R19 Frente B §8.d — Reparto XLSX binario legacy-compatible.
 *
 * Reemplaza el stub TSV de R18 (`exports.repository.ts` serialize xlsx).
 *
 * Contrato legacy (ver `src/pure/reparto-excel-export-rows.js` v1505/v1512/v1565):
 *   Columnas EXACTAS en orden:
 *     1. Codigo               (string, SKU)
 *     2. Cliente              (string)
 *     3. Backorder            (int)       — protegida
 *     4. Stock disponible     (int)       — protegida
 *     5. Asignado             (int)       — editable (arranca 0)
 *     6. Vuelve a backorder   (formula)   — "=C{row}-E{row}-G{row}"  — protegida
 *     7. Eliminar             (int)       — editable (arranca 0)
 *     8. Reparto ID           (string)    — protegida (celda gris)
 *     9. CardCode             (string)    — protegida (celda gris)
 *    10. En tránsito          (int)       — protegida (v1565 §E4.3)
 *
 * Reglas:
 *   - Hoja protegida con password OFF (asig/Eliminar editables, resto locked).
 *   - Fila header en bold + fill gris claro.
 *   - Freeze pane en fila 1.
 *   - Formula en col F (Vuelve a backorder) por cada row data.
 *   - Column widths razonables para lectura humana (Pablo).
 *
 * Output: Buffer binario XLSX (ZIP OOXML). NO CSV fallback.
 *
 * Reglas duras (R19 §9):
 *   - Si la libreria `exceljs` no esta disponible -> THROW, NO fallback CSV.
 *   - El shape debe ser identico al legacy. Se validan columnas via test.
 */

export interface RepartoRow {
  readonly codigo: string;
  readonly cliente: string;
  readonly backorder: number | null;
  readonly stockDisponible: number | null;
  readonly asignado?: number | null;
  readonly eliminar?: number | null;
  readonly repartoId: string;
  readonly cardCode: string;
  readonly enTransito?: number | null;
  readonly notice?: boolean; // Fila aviso multi-reparto.
}

export interface RepartoXlsxMeta {
  readonly totalFilas: number;
  readonly totalBackorder: number;
  readonly totalStock: number;
  readonly generatedAt: string;
}

export const REPARTO_XLSX_COLUMNS = [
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
] as const;

export type RepartoXlsxColumn = (typeof REPARTO_XLSX_COLUMNS)[number];

export interface GenerateRepartoXlsxInput {
  readonly rows: ReadonlyArray<RepartoRow>;
  readonly meta?: Partial<RepartoXlsxMeta>;
  readonly sheetName?: string;
}

export interface GeneratedXlsxArtifact {
  readonly buffer: Buffer;
  readonly rowCount: number;
  readonly byteLength: number;
  readonly sheetName: string;
  readonly columns: ReadonlyArray<string>;
  readonly meta: RepartoXlsxMeta;
}

/**
 * Genera el buffer XLSX binario del template Reparto legacy-compatible.
 */
export async function generateRepartoXlsx(
  input: GenerateRepartoXlsxInput,
): Promise<GeneratedXlsxArtifact> {
  const sheetName = input.sheetName ?? 'Reparto';
  const wb = new ExcelJS.Workbook();
  wb.creator = 'shimano-app-vendedores';
  wb.created = new Date();
  wb.modified = new Date();

  const ws = wb.addWorksheet(sheetName, {
    properties: { defaultColWidth: 14 },
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  // Header row.
  ws.columns = REPARTO_XLSX_COLUMNS.map((name) => ({
    header: name,
    key: name,
    width: columnWidthFor(name),
  }));

  // Style header.
  const header = ws.getRow(1);
  header.font = { bold: true };
  header.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE0E0E0' },
  };
  header.alignment = { vertical: 'middle', horizontal: 'left' };

  // Data rows.
  let totalBackorder = 0;
  let totalStock = 0;
  let rowIdx = 2;
  for (const r of input.rows) {
    const asig = r.asignado ?? 0;
    const elim = r.eliminar ?? 0;
    const trans = r.enTransito ?? 0;
    ws.addRow({
      Codigo: r.codigo,
      Cliente: r.cliente,
      Backorder: r.backorder ?? 0,
      'Stock disponible': r.stockDisponible ?? 0,
      Asignado: asig,
      'Vuelve a backorder': { formula: `C${rowIdx}-E${rowIdx}-G${rowIdx}` },
      Eliminar: elim,
      'Reparto ID': r.repartoId,
      CardCode: r.cardCode,
      'En tránsito': trans,
    });
    totalBackorder += r.backorder ?? 0;
    totalStock += r.stockDisponible ?? 0;

    // Notice rows (SKU multi-reparto): aplicar fill amarillo.
    if (r.notice) {
      const row = ws.getRow(rowIdx);
      row.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFFF59D' },
      };
      row.font = { italic: true, color: { argb: 'FF666600' } };
    }

    // Columnas protegidas: C, D, F, H, I, J (backorder, stock, formula, repartoId, cardCode, transito).
    const dataRow = ws.getRow(rowIdx);
    const lockedCols = [3, 4, 6, 8, 9, 10];
    const editableCols = [5, 7]; // Asignado, Eliminar.
    for (const colN of lockedCols) {
      const cell = dataRow.getCell(colN);
      cell.protection = { locked: true };
      if (colN === 8 || colN === 9) {
        // Celda gris para repartoId/cardCode (tecnicas).
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFEEEEEE' },
        };
      }
    }
    for (const colN of editableCols) {
      const cell = dataRow.getCell(colN);
      cell.protection = { locked: false };
    }

    rowIdx += 1;
  }

  // Protect the sheet. Password opcional — legacy no usa, lo dejamos sin
  // password para que un usuario pueda editar si realmente necesita, pero
  // el unlock visual queda en celdas Asignado/Eliminar.
  await ws.protect('', {
    selectLockedCells: true,
    selectUnlockedCells: true,
    formatCells: false,
    formatColumns: false,
    formatRows: false,
    insertColumns: false,
    insertRows: false,
    insertHyperlinks: false,
    deleteColumns: false,
    deleteRows: false,
    sort: true,
    autoFilter: true,
    pivotTables: false,
  });

  // Freeze header (ya aplicado via views).

  // ExcelJS writeBuffer devuelve ArrayBuffer-like. Normalizamos a Buffer
  // de Node para transporte HTTP + tests.
  const arrayBuf = (await wb.xlsx.writeBuffer()) as ArrayBuffer | Uint8Array;
  const buf: Buffer =
    arrayBuf instanceof Uint8Array
      ? Buffer.from(arrayBuf.buffer, arrayBuf.byteOffset, arrayBuf.byteLength)
      : Buffer.from(arrayBuf);

  const meta: RepartoXlsxMeta = {
    totalFilas: input.rows.length,
    totalBackorder,
    totalStock,
    generatedAt: new Date().toISOString(),
    ...input.meta,
  };

  return {
    buffer: buf,
    rowCount: input.rows.length,
    byteLength: buf.byteLength,
    sheetName,
    columns: REPARTO_XLSX_COLUMNS,
    meta,
  };
}

/**
 * Lee de vuelta el XLSX y devuelve la grilla + metadata — util para tests
 * de contrato.
 */
export async function parseRepartoXlsx(buf: Buffer): Promise<{
  readonly sheetName: string;
  readonly columns: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<string | number | null>>;
  readonly formulas: Record<string, string>;
}> {
  const wb = new ExcelJS.Workbook();
  // ExcelJS acepta Buffer en runtime pero el tipado es ArrayBuffer-ish.
  // Normalizamos para el load.
  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  await wb.xlsx.load(u8 as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('empty_workbook');

  const headerRow = ws.getRow(1);
  const columns: string[] = [];
  for (let i = 1; i <= REPARTO_XLSX_COLUMNS.length; i += 1) {
    const v = headerRow.getCell(i).value;
    columns.push(v == null ? '' : String(v));
  }

  const rows: Array<Array<string | number | null>> = [];
  const formulas: Record<string, string> = {};
  for (let rIdx = 2; rIdx <= ws.rowCount; rIdx += 1) {
    const row: Array<string | number | null> = [];
    const r = ws.getRow(rIdx);
    for (let c = 1; c <= REPARTO_XLSX_COLUMNS.length; c += 1) {
      const cell = r.getCell(c);
      if (cell.formula) {
        formulas[cell.address] = cell.formula;
        // En ExcelJS, cell.value para formula es un objeto { formula, result }
        const result = (cell.value as { result?: number | string | null })?.result;
        row.push(result ?? null);
      } else {
        row.push(cell.value as string | number | null);
      }
    }
    rows.push(row);
  }

  return {
    sheetName: ws.name,
    columns,
    rows,
    formulas,
  };
}

function columnWidthFor(name: RepartoXlsxColumn): number {
  switch (name) {
    case 'Codigo':
      return 16;
    case 'Cliente':
      return 32;
    case 'Backorder':
      return 10;
    case 'Stock disponible':
      return 14;
    case 'Asignado':
      return 10;
    case 'Vuelve a backorder':
      return 16;
    case 'Eliminar':
      return 10;
    case 'Reparto ID':
      return 20;
    case 'CardCode':
      return 14;
    case 'En tránsito':
      return 12;
    default:
      return 14;
  }
}
