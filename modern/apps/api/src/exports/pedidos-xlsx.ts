import ExcelJS from 'exceljs';
import {
  PEDIDO_EXPORT_COLUMNS,
  type PedidoExportRow,
} from '@shimano/shared';

/**
 * R20 Frente C §11 — Pedidos XLSX REAL OpenXML.
 *
 * Reemplaza el stub TSV-wrapped de R18 (`exports.repository.ts#serialize`
 * format=xlsx) por un Workbook OpenXML binario generado con `exceljs`.
 *
 * Reglas (R20 §11 + feedback QuilGym / Mariano):
 *   - Content-Type MUST be `application/vnd.openxmlformats-officedocument.
 *     spreadsheetml.sheet` (handled upstream en `routes/exports.ts`).
 *   - Workbook debe cargar con `new ExcelJS.Workbook().xlsx.load(buffer)` sin
 *     errores (no TSV, no CSV wrapped).
 *   - Primera hoja llamada "Pedidos". Cell A1 = 'pedido_id' (header canonico
 *     primera columna de `PEDIDO_EXPORT_COLUMNS`).
 *   - NO abreviar montos: 2 decimales plenos (ARS numeric); NUNCA `k`/`M`.
 *   - Fechas: ISO 8601 UTC con `Z`.
 *   - Columnas idénticas en orden a `PEDIDO_EXPORT_COLUMNS` (sin divergencia
 *     CSV/XLSX; invariante R17).
 *   - Header en bold, freeze pane row 1.
 *
 * NO fallback — si `exceljs` falla, throw. Esta es la fuente de verdad del
 * payload XLSX.
 */

export interface GeneratePedidosXlsxInput {
  readonly rows: ReadonlyArray<PedidoExportRow>;
  readonly sheetName?: string;
}

export interface GeneratedPedidosXlsx {
  readonly buffer: Buffer;
  readonly rowCount: number;
  readonly byteLength: number;
  readonly sheetName: string;
  readonly columns: ReadonlyArray<string>;
}

/**
 * Genera un Workbook OpenXML binario con las filas de pedidos export.
 */
export async function generatePedidosXlsx(
  input: GeneratePedidosXlsxInput,
): Promise<GeneratedPedidosXlsx> {
  const sheetName = input.sheetName ?? 'Pedidos';
  const wb = new ExcelJS.Workbook();
  wb.creator = 'shimano-app-vendedores';
  wb.created = new Date();
  wb.modified = new Date();

  const ws = wb.addWorksheet(sheetName, {
    properties: { defaultColWidth: 16 },
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  // Definir columnas en el ORDEN canonico.
  ws.columns = PEDIDO_EXPORT_COLUMNS.map((name) => ({
    header: name,
    key: name,
    width: columnWidthFor(name),
  }));

  // Estilo header: bold + fill gris claro.
  const header = ws.getRow(1);
  header.font = { bold: true };
  header.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE0E0E0' },
  };
  header.alignment = { vertical: 'middle', horizontal: 'left' };

  // Filas de datos. ExcelJS auto-mapea `addRow(obj)` por key = header.
  for (const r of input.rows) {
    ws.addRow({
      pedido_id: r.pedido_id,
      order_number: r.order_number,
      vendedor_id: r.vendedor_id,
      cliente_id: r.cliente_id,
      state: r.state,
      doc_num: r.doc_num,
      source: r.source,
      confirmed_at: r.confirmed_at,
      created_at: r.created_at,
      line_index: r.line_index,
      line_sku: r.line_sku,
      line_cantidad: r.line_cantidad,
      line_qty_open: r.line_qty_open,
      line_qty_invoiced: r.line_qty_invoiced,
      line_qty_cancelled: r.line_qty_cancelled,
      line_estado: r.line_estado,
      // Numeric montos. Formato visual con 2 decimales (numFmt).
      line_precio_unitario_ars: r.line_precio_unitario_ars,
      line_subtotal_bruto_ars: r.line_subtotal_bruto_ars,
    });
  }

  // numFmt para columnas ARS: 2 decimales NO abreviadas.
  const priceCol = ws.getColumn('line_precio_unitario_ars');
  const subtotalCol = ws.getColumn('line_subtotal_bruto_ars');
  priceCol.numFmt = '0.00';
  subtotalCol.numFmt = '0.00';

  // writeBuffer devuelve ArrayBuffer-like. Normalizamos a Buffer Node.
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
    columns: PEDIDO_EXPORT_COLUMNS,
  };
}

function columnWidthFor(name: string): number {
  switch (name) {
    case 'pedido_id':
      return 28;
    case 'order_number':
      return 12;
    case 'vendedor_id':
    case 'cliente_id':
      return 20;
    case 'state':
    case 'source':
    case 'line_estado':
      return 12;
    case 'doc_num':
      return 12;
    case 'confirmed_at':
    case 'created_at':
      return 24;
    case 'line_index':
      return 10;
    case 'line_sku':
      return 20;
    case 'line_cantidad':
    case 'line_qty_open':
    case 'line_qty_invoiced':
    case 'line_qty_cancelled':
      return 12;
    case 'line_precio_unitario_ars':
    case 'line_subtotal_bruto_ars':
      return 18;
    default:
      return 16;
  }
}
