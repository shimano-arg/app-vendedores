// Visita / Contacto rápido en lista para tildar (diseño de Target Altas).
import { describe, expect, it } from 'vitest';
import {
  clientesParaTildar,
  filtrarClientesRapidos,
  mesesRapidos,
  textoResumen,
  yaRegistrados,
} from '../../src/pure/visitas-rapidas.js';

const PUNTOS = [
  { province: 'PROV A', name: 'LOC 1', clients: ['CLIENTE UNO', 'CLIENTE DOS', 'SIN ALTA'] },
  { province: 'PROV B', name: 'LOC 2', clients: ['CLIENTE TRES', 'CLIENTE UNO'] },
];
const confirmado = (_p, _l, n) => n !== 'SIN ALTA';
const vendedorDe = (p, n) => (n === 'CLIENTE TRES' ? 'VEND B' : 'VEND A');

describe('clientes para tildar', () => {
  it('solo clientes con alta, de los vendedores permitidos, sin repetir, por nombre', () => {
    const r = clientesParaTildar({
      puntos: PUNTOS,
      altas: [],
      esConfirmado: confirmado,
      vendedorDe,
      permitidos: new Set(['VEND A']),
    });
    expect(r.map((c) => c.nombre)).toEqual(['CLIENTE DOS', 'CLIENTE UNO']);
    expect(r[1]).toMatchObject({ localidad: 'LOC 1', provincia: 'PROV A' });
  });
  it('sin restricción (admin): todos; suma altas con código SAP o provisorias', () => {
    const r = clientesParaTildar({
      puntos: PUNTOS,
      altas: [
        {
          comercio: 'ALTA SAP',
          cardCodeSap: 'C9',
          localidad: 'L',
          provincia: 'P',
          assignedVendor: 'VEND C',
        },
        { comercio: 'PROVISORIO X', manualSapPending: true, assignedVendor: 'VEND A' },
        { comercio: 'RECHAZADA' },
        { comercio: 'CLIENTE UNO', cardCodeSap: 'C1' },
      ],
      esConfirmado: confirmado,
      vendedorDe,
      permitidos: null,
    });
    expect(r.map((c) => c.nombre)).toEqual([
      'ALTA SAP',
      'CLIENTE DOS',
      'CLIENTE TRES',
      'CLIENTE UNO',
      'PROVISORIO X',
    ]);
  });
  it('las altas también respetan los vendedores permitidos', () => {
    const r = clientesParaTildar({
      puntos: [],
      altas: [{ comercio: 'ALTA SAP', cardCodeSap: 'C9', assignedVendor: 'VEND C' }],
      esConfirmado: confirmado,
      vendedorDe,
      permitidos: new Set(['VEND A']),
    });
    expect(r).toEqual([]);
  });
});

describe('ya registrados en el mes', () => {
  const visitas = [
    { tienda: 'Cliente Uno', mes: 'DICIEMBRE', anio: 2026, interactionType: 'visita' },
    { tienda: 'CLIENTE DOS', mes: 'DICIEMBRE', anio: 2026, interactionType: 'contacto' },
    { tienda: 'CLIENTE TRES', mes: 'NOVIEMBRE', anio: 2026, interactionType: 'visita' },
    { tienda: 'CLIENTE CUATRO', mes: 'DICIEMBRE', anio: '2026' },
  ];
  it('mismo mes, año y tipo; sin tipo cuenta como visita; nombre sin mayúsculas', () => {
    const v = yaRegistrados(visitas, { mes: 'DICIEMBRE', anio: 2026, tipo: 'visita' });
    expect([...v].sort()).toEqual(['cliente cuatro', 'cliente uno']);
    const c = yaRegistrados(visitas, { mes: 'DICIEMBRE', anio: 2026, tipo: 'contacto' });
    expect([...c]).toEqual(['cliente dos']);
  });
});

describe('buscador, meses y resumen', () => {
  const lista = [
    { nombre: 'CASA DEL PESCADOR', localidad: 'Rosario', provincia: 'Santa Fe', cardCode: 'C100' },
    { nombre: 'NAUTICA SUR', localidad: 'Parana', provincia: 'Entre Rios', cardCode: 'C200' },
  ];
  it('busca por nombre, localidad o código, sin importar acentos ni mayúsculas', () => {
    expect(filtrarClientesRapidos(lista, 'paraná').map((c) => c.cardCode)).toEqual(['C200']);
    expect(filtrarClientesRapidos(lista, 'c100 rosario')).toHaveLength(1);
    expect(filtrarClientesRapidos(lista, '')).toHaveLength(2);
  });
  it('13 meses: el actual primero, con el mes en mayúsculas como lo guarda la app', () => {
    const m = mesesRapidos(new Date(2026, 0, 15));
    expect(m).toHaveLength(13);
    expect(m[0]).toEqual({ value: '2026-01', mes: 'ENERO', anio: 2026, label: 'Enero 2026' });
    expect(m[1]).toMatchObject({ mes: 'DICIEMBRE', anio: 2025 });
  });
  it('resumen', () => {
    expect(textoResumen(3, 2, 85)).toBe('3 nuevos · 2 ya registrados · 85 clientes');
    expect(textoResumen(1, 0, 1)).toBe('1 nuevo · 1 cliente');
  });
});
