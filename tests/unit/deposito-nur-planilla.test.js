import { describe, expect, it } from 'vitest';
import {
  filasDesdeGrilla,
  juntarFilas,
  leerFecha,
  leerRemito,
  ubicarColumnas,
} from '../../functions/core/deposito-nur-planilla-core.js';

// Estructura de octubre de 2026, con datos inventados.
const BLOQUES = [
  '',
  'INFO PDF',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  'STATUS SISTEMA',
  '',
  'CIC',
];
const TITULOS = [
  '#',
  'CUIT',
  'Categoría',
  'Numero Pedido ',
  'Razón social',
  'Fecha Rto.',
  'Fecha y hora recepción ',
  'Domicilio',
  'Estado',
  'Fecha',
  'Bultos',
  '',
  'Estado',
  'Fecha',
  'Fecha',
  'Estado',
  'Obs',
  'Fecha conforme',
  '',
  'Status',
  'Conforme',
];
const ubicar = (b = BLOQUES, t = TITULOS) => ubicarColumnas('seguimiento', [b, t]);
const quitar = (i) => (_, k) => k !== i;

describe('ubicarColumnas', () => {
  it('ubica por bloque y encabezado, con repetidos y espacios al final', () => {
    expect(ubicar()).toEqual({
      ok: true,
      primeraFila: 3,
      columnas: {
        categoria: 2,
        remito: 3,
        recibido: 6,
        estado: 12,
        despacho: 13,
        conforme: 17,
      },
    });
  });
  it('sigue a las columnas si se mueven de lugar', () => {
    const r = ubicar(['', '', ...BLOQUES], ['Nueva', 'Otra', ...TITULOS]);
    expect(r.columnas).toMatchObject({ remito: 5, estado: 14, despacho: 15, conforme: 19 });
  });
  it('ignora mayúsculas, acentos y espacios de más', () => {
    const r = ubicar(
      BLOQUES,
      TITULOS.map(
        (t) =>
          `  ${t
            .toUpperCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')}  `
      )
    );
    expect(r.ok).toBe(true);
  });
  it('si falta un encabezado dice cuál y no devuelve columnas', () => {
    const r = ubicar(BLOQUES.filter(quitar(3)), TITULOS.filter(quitar(3)));
    expect(r).toEqual({ ok: false, faltan: ['Numero Pedido'] });
  });
  it('un encabezado repetido en el mismo bloque no se adivina', () => {
    const t = [...TITULOS];
    t[4] = 'Numero Pedido';
    expect(ubicar(BLOQUES, t)).toEqual({ ok: false, faltan: ['Numero Pedido (repetido)'] });
  });
  it('si cambia el nombre del bloque del estado, avisa', () => {
    const b = [...BLOQUES];
    b[12] = 'OTRO';
    expect(ubicar(b).faltan).toContain('STATUS SISTEMA / Estado');
  });
  it('Datos Entregas: encabezados en la primera fila que los tenga', () => {
    const t = [
      'Remito',
      'Despacho inicial',
      'Entrega final',
      'Transportista final',
      'Estado final',
    ];
    expect(ubicarColumnas('entregas', [t, []])).toMatchObject({ ok: true, primeraFila: 2 });
    expect(ubicarColumnas('entregas', [['TITULO'], t])).toMatchObject({
      ok: true,
      primeraFila: 3,
      columnas: { remito: 0, despacho: 1, entrega: 2, transportista: 3 },
    });
  });
});

describe('leerFecha', () => {
  it.each([
    [46379, '2026-12-23T03:00:00.000Z'],
    [46379.5, '2026-12-23T15:00:00.000Z'],
    ['23/12/2026', '2026-12-23T03:00:00.000Z'],
    ['3/12/26', '2026-12-03T03:00:00.000Z'],
    ['03/12/2026 14:05', '2026-12-03T17:05:00.000Z'],
    ['03-12-2026 2:05:10 p. m.', '2026-12-03T17:05:10.000Z'],
    ['2026-12-03', '2026-12-03T03:00:00.000Z'],
    [' 03.12.2026 ', '2026-12-03T03:00:00.000Z'],
  ])('%s → %s', (v, esperado) => expect(leerFecha(v)).toBe(esperado));
  it.each([
    [''],
    [null],
    [undefined],
    ['-'],
    ['31/02/2026'],
    ['12/23/2026'],
    [5],
    ['retira'],
    [true],
  ])('%s no es una fecha', (v) => expect(leerFecha(v)).toBe(null));
});

describe('leerRemito', () => {
  it.each([
    [129429, { remito: '129429', segunda: false }],
    [' 129429 ', { remito: '129429', segunda: false }],
    ['00129429', { remito: '129429', segunda: false }],
    ['R 0001-00129429', { remito: '129429', segunda: false }],
    [7129429, { remito: '129429', segunda: true }],
    ['7129429', { remito: '129429', segunda: true }],
  ])('%s', (v, esperado) => expect(leerRemito(v)).toEqual(esperado));
  it.each([[''], [null], ['ANULADO'], [8129429], [12.5], ['12'], ['129429 / 129430']])(
    '%s se descarta',
    (v) => expect(leerRemito(v)).toBe(null)
  );
});

describe('juntarFilas', () => {
  const fila = (x) => ({ categoria: 'F', remito: 100001, estado: 'PENDIENTE', ...x });
  it('arma un remito con sus fechas', () => {
    const { remitos } = juntarFilas(
      [fila({ recibido: '22/12/2026 10:00', despacho: '23/12/2026' })],
      []
    );
    expect(remitos.get('100001')).toEqual({
      remito: '100001',
      categoria: 'F',
      transportista: null,
      salida: {
        estado: 'despachado',
        recibidoEl: '2026-12-22T13:00:00.000Z',
        despachadoEl: '2026-12-23T03:00:00.000Z',
        entregadoEl: null,
      },
      segundaSalida: null,
    });
  });
  it('saltea las filas vacías sin anotarlas', () => {
    expect(juntarFilas([{}, { remito: '', estado: '' }], [])).toMatchObject({ avisos: [] });
  });
  it('la segunda salida va en su remito, no es uno nuevo', () => {
    const { remitos } = juntarFilas(
      [fila({ despacho: '20/12/2026' }), fila({ remito: 7100001, estado: 'PREPARADO' })],
      []
    );
    expect([...remitos.keys()]).toEqual(['100001']);
    expect(remitos.get('100001')).toMatchObject({
      salida: { estado: 'despachado' },
      segundaSalida: { estado: 'preparado' },
    });
  });
  it('un remito en dos filas se completa y se anota', () => {
    const { remitos, avisos } = juntarFilas([fila({ despacho: '20/12/2026' }), fila({})], []);
    expect(remitos.get('100001').salida.estado).toBe('despachado');
    expect(avisos).toEqual([{ fila: 1, motivo: 'repetido' }]);
  });
  it('Datos Entregas completa salida, entrega y transportista', () => {
    const { remitos } = juntarFilas(
      [fila({ estado: 'DESPACHADO' })],
      [
        {
          remito: '100001',
          despacho: '21/12/2026',
          entrega: '22/12/2026',
          transportista: ' Expreso X ',
        },
      ]
    );
    expect(remitos.get('100001')).toMatchObject({
      transportista: 'Expreso X',
      salida: { estado: 'entregado' },
    });
  });
  it('Datos Entregas no agrega remitos que no estén en Seguimiento', () => {
    expect(juntarFilas([], [{ remito: 100009, despacho: '21/12/2026' }]).remitos.size).toBe(0);
  });
  it('anota remito ilegible, estado desconocido y fecha ilegible', () => {
    const { avisos } = juntarFilas(
      [
        fila({ remito: 'x' }),
        fila({ estado: 'EN PAUSA' }),
        fila({ remito: 100002, despacho: 'mañana' }),
      ],
      []
    );
    expect(avisos).toEqual([
      { fila: 0, motivo: 'remito ilegible' },
      { fila: 1, motivo: 'estado desconocido', valor: 'EN PAUSA' },
      { fila: 2, motivo: 'fecha ilegible', valor: 'despacho' },
    ]);
  });
});

it('filasDesdeGrilla toma solo las columnas pedidas', () => {
  expect(
    filasDesdeGrilla({ primeraFila: 3, columnas: { remito: 1 } }, [['a'], ['b'], ['cuit', 5], []])
  ).toEqual([{ remito: 5 }, { remito: undefined }]);
});
