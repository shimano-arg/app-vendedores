/** Excel de Cartera: mismo archivo que la pantalla vieja (hay una prueba celda por celda). */
import { labelForFichaField } from '../../pure/ficha-cliente-labels.js';
import type { ClienteCartera, DocCartera } from '../../shared/cartera/tipos';
import { filasVisibles, TARJETAS, type Vista } from '../../shared/cartera/vista';

const ENCABEZADOS = [
  'Cliente',
  'Provincia',
  'Localidad',
  'Tipo',
  'Última visita presencial',
  'Último contacto',
  'Última compra',
  'Fact 12M (ARS)',
  'Deuda abierta (ARS)',
  'Días sin visita',
  'Días sin compra',
  'CardCode SAP',
];
const BLANCO = { argb: 'FFFFFFFF' };
const PESOS = '"$"#,##0';

const fila = (c: ClienteCartera) => [
  c.clientName || '',
  c.provincia || '',
  c.localidad || '',
  labelForFichaField('cliTipo', c.cliTipo),
  c.ultimaVisitaPresencial || '',
  c.ultimoContacto || '',
  c.ultimaCompra || '',
  c.facturado12M || 0,
  c.deudaAbierta || 0,
  c.diasSinVisitaPresencial,
  c.diasSinCompra,
  c.cardCode || '',
];

// biome-ignore lint/suspicious/noExplicitAny: ExcelJS se carga del CDN, sin tipos.
export function armarLibro(ExcelJS: any, vendedor: string, doc: DocCartera, vista: Vista) {
  const filtro = TARJETAS.find((t) => t.filtro === vista.filtro)?.nombre ?? 'Todos';
  const libro = new ExcelJS.Workbook();
  const hoja = libro.addWorksheet('Cartera');

  hoja.mergeCells('A1:L1');
  const titulo = hoja.getCell('A1');
  titulo.value = `Cartera de ${vendedor} — ${filtro} — Snapshot ${doc.snapshotDate}`;
  titulo.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF22C55E' } };
  titulo.font = { bold: true, color: BLANCO, size: 14 };
  titulo.alignment = { horizontal: 'center', vertical: 'middle' };
  hoja.getRow(1).height = 30;

  ENCABEZADOS.forEach((texto, i) => {
    const celda = hoja.getRow(2).getCell(i + 1);
    celda.value = texto;
    celda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF074F69' } };
    celda.font = { bold: true, color: BLANCO };
    celda.alignment = { horizontal: 'center' };
  });

  filasVisibles(doc.clientes, vista).forEach((cliente, i) => {
    const renglon = hoja.getRow(3 + i);
    fila(cliente).forEach((valor, col) => {
      renglon.getCell(col + 1).value = valor;
    });
    renglon.getCell(8).numFmt = PESOS;
    renglon.getCell(9).numFmt = PESOS;
  });

  hoja.columns.forEach((columna: { width: number }, i: number) => {
    columna.width = i === 0 ? 30 : i >= 4 && i <= 6 ? 18 : 14;
  });
  return libro;
}

export const nombreArchivo = (vendedor: string, doc: DocCartera, vista: Vista) =>
  `Cartera_${vendedor.replace(/\s+/g, '_')}_${vista.filtro}_${doc.snapshotDate}.xlsx`;

export async function exportar(vendedor: string, doc: DocCartera, vista: Vista): Promise<void> {
  await window.loadExcelJS?.();
  if (!window.ExcelJS) throw new Error('ExcelJS no disponible');
  const contenido = await armarLibro(window.ExcelJS, vendedor, doc, vista).xlsx.writeBuffer();
  const url = URL.createObjectURL(
    new Blob([contenido], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
  );
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = nombreArchivo(vendedor, doc, vista);
  document.body.appendChild(enlace);
  enlace.click();
  enlace.remove();
  URL.revokeObjectURL(url);
}
