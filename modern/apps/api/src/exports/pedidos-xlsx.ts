import ExcelJS from 'exceljs';
import { PEDIDO_EXPORT_COLUMNS } from '@shimano/shared';

/**
 * R20 Frente F §G8 — Pedidos XLSX binario OpenXML real.
 *
 * Reemplaza el stub TSV (`#XLSX-STUB\tv1\n...`) de R15/R18/R19 por un
 * workbook ExcelJS real generado con `workbook.xlsx.writeBuffer()`.
 *
 * Contrato:
 *   - Mismas columnas que CSV (invariante — no divergencia): las 18 de
 *     `PEDIDO_EXPORT_COLUMNS` del paquete shared.
 *   - Numeric cells para columnas numéricas (precio, subtotal, cantidades,
 *     line_index). ExcelJS las escribe como `<c t="n">`.
 *   - String para texto. Null como celda vacía.
 *   - Datos ISO 8601 UTC se escriben como strings (no Date — evita timezone
 *     drift en Excel). El lector puede parsear.
 *   - Header en negrita + fondo gris + freeze fila 1.
 *   - NO fórmulas: pedidos export es tabla plana para análisis.
 *
 * Output: Buffer binario ZIP OOXML (`.xlsx`) listo para transporte HTTP
 * con `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.
 *
 * Reglas duras (CLAUDE.md § calidad):
 *   - NO fallback CSV. Si exceljs falla, propagar error.
 *   - NO abreviación de montos. Precio y subtotal van como Number con
 *     precisión 2 decimales. Excel formatea con locale del usuario; el
 *     feedback "nunca $765k/$1,09M" se cumple al no stringificar con
 *     sufijo k/M en origen.
 */

const NUMERIC_COLUMNS = new Set<string>([
  'line_index',
  'line_cantidad',
  'line_qty_open',
  'line_qty_invoiced',
  'line_qty_cancelled',
  'line_precio_unitario_ars',
  'line_subtotal_bruto_ars',
]);

export async function generatePedidosXlsx(
  tuples: ReadonlyArray<ReadonlyArray<unknown>>,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'shimano-app-vendedores';
  wb.created = new Date();
  wb.modified = new Date();

  const ws = wb.addWorksheet('Pedidos', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  ws.columns = PEDIDO_EXPORT_COLUMNS.map((name) => ({
    header: name,
    key: name,
    width: widthFor(name),
  }));

  // Header styling
  const header = ws.getRow(1);
  header.font = { bold: true };
  header.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE0E0E0' },
  };
  header.alignment = { vertical: 'middle', horizontal: 'left' };

  // Write rows preserving numeric vs string types.
  for (const t of tuples) {
    const row = ws.addRow(
      PEDIDO_EXPORT_COLUMNS.map((name, idx) => {
        const v = t[idx];
        if (v === null || v === undefined) return null;
        if (NUMERIC_COLUMNS.has(name)) {
          const n = typeof v === 'number' ? v : Number(v);
          return Number.isFinite(n) ? n : null;
        }
        return typeof v === 'string' ? v : String(v);
      }),
    );
    // Number format for montos: ARS with 2 decimals (no abbreviation).
    const priceIdx = PEDIDO_EXPORT_COLUMNS.indexOf('line_precio_unitario_ars') + 1;
    const subIdx = PEDIDO_EXPORT_COLUMNS.indexOf('line_subtotal_bruto_ars') + 1;
    row.getCell(priceIdx).numFmt = '#,##0.00';
    row.getCell(subIdx).numFmt = '#,##0.00';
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
    case 'pedido_id':
      return 22;
    case 'order_number':
      return 14;
    case 'vendedor_id':
      return 14;
    case 'cliente_id':
      return 20;
    case 'state':
      return 12;
    case 'doc_num':
      return 12;
    case 'source':
      return 12;
    case 'confirmed_at':
    case 'created_at':
      return 22;
    case 'line_index':
      return 6;
    case 'line_sku':
      return 18;
    case 'line_cantidad':
    case 'line_qty_open':
    case 'line_qty_invoiced':
    case 'line_qty_cancelled':
      return 10;
    case 'line_estado':
      return 12;
    case 'line_precio_unitario_ars':
    case 'line_subtotal_bruto_ars':
      return 16;
    default:
      return 14;
  }
}
