// El Excel de la pantalla nueva, celda por celda, con ExcelJS de verdad.
// Está acá porque ExcelJS es dependencia de functions/.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { armarLibro, nombreArchivo } from '../../src/react/cartera/excel';
import { VISTA_INICIAL } from '../../src/shared/cartera/vista';

const ExcelJS = createRequire(new URL('../../functions/package.json', import.meta.url))('exceljs');
const cliente = (n, extra) => ({
  clientName: `Cliente ${n}`,
  provincia: 'Prov',
  localidad: 'Loc',
  cliTipo: 'B',
  ultimaVisitaPresencial: '2026-12-01',
  ultimoContacto: '2026-12-02',
  ultimaCompra: '2026-12-03',
  facturado12M: 1000.5,
  deudaAbierta: 20,
  diasSinVisitaPresencial: 25,
  diasSinCompra: n,
  cardCode: `C${n}`,
  ...extra,
});
const vacio = Object.fromEntries(Object.keys(cliente(0)).map((k) => [k, null]));
const doc = {
  snapshotDate: '2026-12-26',
  clientes: [cliente(5), vacio, cliente(95), cliente(7, { clientName: 'Otro' })],
};
const vista = { ...VISTA_INICIAL, busqueda: 'CLIENTE' };

describe('Excel de Cartera', () => {
  it('título, encabezados, filas filtradas y ordenadas, y formatos', async () => {
    const libro = new ExcelJS.Workbook();
    await libro.xlsx.load(await armarLibro(ExcelJS, 'VENDEDOR A', doc, vista).xlsx.writeBuffer());
    const hoja = libro.getWorksheet('Cartera');
    const fila = (n) => hoja.getRow(n).values.slice(1);
    expect(hoja.getCell('A1').value).toBe(
      'Cartera de VENDEDOR A — TOTAL CARTERA — Snapshot 2026-12-26'
    );
    expect(hoja.model.merges).toEqual(['A1:L1']);
    expect(fila(2)).toEqual([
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
    ]);
    const datos = (n) => [
      `Cliente ${n}`,
      'Prov',
      'Loc',
      'B - sin descuento',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      1000.5,
      20,
      25,
      n,
      `C${n}`,
    ];
    expect([fila(3), fila(4), hoja.rowCount]).toEqual([datos(95), datos(5), 4]);
    expect([hoja.getCell('H3').numFmt, hoja.getCell('I4').numFmt]).toEqual([
      '"$"#,##0',
      '"$"#,##0',
    ]);
    expect(hoja.columns.map((c) => c.width)).toEqual([
      30, 14, 14, 14, 18, 18, 18, 14, 14, 14, 14, 14,
    ]);
  });

  it('un cliente sin datos sale en blanco, con ceros en los importes', () => {
    const hoja = armarLibro(
      ExcelJS,
      'A',
      { ...doc, clientes: [vacio] },
      VISTA_INICIAL
    ).getWorksheet('Cartera');
    expect(hoja.getRow(3).values.slice(1)).toEqual([
      '',
      '',
      '',
      '-',
      '',
      '',
      '',
      0,
      0,
      undefined,
      undefined,
      '',
    ]);
  });

  it('nombre del archivo', () => {
    expect(nombreArchivo('VENDEDOR A', doc, vista)).toBe(
      'Cartera_VENDEDOR_A_todos_2026-12-26.xlsx'
    );
  });
});
