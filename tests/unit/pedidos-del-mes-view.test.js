import { describe, expect, it } from 'vitest';
import {
  filtrarClientes,
  fmtArs,
  fmtUds,
  opcionesVendedor,
  totalesDe,
} from '../../src/pure/pedidos-del-mes-view.js';

const CLIENTES = [
  {
    cardCode: 'C1',
    nombre: 'FOLCA S.R.L',
    localidad: 'Arroyito',
    provincia: 'CORDOBA',
    vendedor: 'PACHI',
    totalArs: 1000,
    skus: [{ sku: 'A' }, { sku: 'B' }],
  },
  {
    cardCode: 'C2',
    nombre: 'PESCA SUR',
    localidad: 'Quilmes',
    provincia: 'BUENOS AIRES',
    vendedor: 'FEDERICO CASTELANELLI',
    totalArs: 500.5,
    skus: [{ sku: 'B' }, { sku: 'C' }],
  },
];

describe('v1540 APP-06 — helpers de Pedidos del mes', () => {
  it('fmtArs: miles con punto y negativos', () => {
    expect(fmtArs(1234567.6)).toBe('$ 1.234.568');
    expect(fmtArs(-2500)).toBe('-$ 2.500');
    expect(fmtArs('x')).toBe('-');
  });
  it('fmtUds: enteros tal cual, decimales con coma', () => {
    expect(fmtUds(3)).toBe('3');
    expect(fmtUds(2.5)).toBe('2,50');
  });
  it('filtrarClientes por nombre, código, localidad y vendedor', () => {
    expect(filtrarClientes(CLIENTES, 'folca', '').map((c) => c.cardCode)).toEqual(['C1']);
    expect(filtrarClientes(CLIENTES, 'c2', '').map((c) => c.cardCode)).toEqual(['C2']);
    expect(filtrarClientes(CLIENTES, 'quilmes sur', '').map((c) => c.cardCode)).toEqual(['C2']);
    expect(filtrarClientes(CLIENTES, '', 'pachi').map((c) => c.cardCode)).toEqual(['C1']);
    expect(filtrarClientes(CLIENTES, '', '')).toHaveLength(2);
    expect(filtrarClientes(null, 'x', '')).toEqual([]);
  });
  it('totalesDe: clientes, SKU distintos e importe', () => {
    expect(totalesDe(CLIENTES)).toEqual({ clientes: 2, skus: 3, ars: 1500.5 });
    expect(totalesDe([])).toEqual({ clientes: 0, skus: 0, ars: 0 });
  });
});

describe('vista Matriz: helpers', async () => {
  const { fmtCorto, primerMesConDatos, etiquetaMes } = await import(
    '../../src/pure/pedidos-del-mes-view.js'
  );
  it('fmtCorto: millones con una decimal, miles sin decimales, cero y negativos', () => {
    expect(fmtCorto(1234567)).toBe('1,2M');
    expect(fmtCorto(12_500_000)).toBe('12,5M');
    expect(fmtCorto(850_400)).toBe('850k');
    expect(fmtCorto(999)).toBe('999');
    expect(fmtCorto(-300_000)).toBe('-300k');
    expect(fmtCorto(0)).toBe('0');
  });
  it('primerMesConDatos: salta los meses del principio sin facturación', () => {
    expect(primerMesConDatos([0, 0, 0, 5, 0, 7])).toBe(3);
    expect(primerMesConDatos([1, 0])).toBe(0);
    expect(primerMesConDatos([0, 0])).toBe(0);
  });
  it('primerMesConDatos: una factura suelta de meses atrás no arrastra columnas vacías', () => {
    expect(primerMesConDatos([0, 240_000, 0, 282_000, 0, 0, 254e6, 313e6, 376e6])).toBe(6);
    expect(primerMesConDatos([5e6, 0, 0, 6e6])).toBe(0);
  });
  it('etiquetaMes: mes corto y año de dos cifras', () => {
    expect(etiquetaMes({ anio: 2026, mes: 7 })).toBe('Jul 26');
    expect(etiquetaMes({ anio: 2027, mes: 1 })).toBe('Ene 27');
  });
});

describe('carga guardada en el teléfono', async () => {
  const { claveGuardada, leerGuardado, guardarCarga } = await import(
    '../../src/pure/pedidos-del-mes-view.js'
  );
  const mem = () => {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
      m,
    };
  };
  const T = Date.parse('2026-12-22T15:00:00Z');
  it('una clave por usuario y vista', () => {
    expect(claveGuardada('u1', 'mes')).toBe('pdm:v1:u1:mes');
    expect(claveGuardada('u1', 'matriz')).toBe('pdm:v1:u1:matriz');
  });
  it('guarda y devuelve la misma carga para el mismo período', () => {
    const s = mem();
    guardarCarga(s, 'pdm:v1:u1:mes', '2026-12', { kpis: { ars: 5 } }, T);
    expect(leerGuardado(s, 'pdm:v1:u1:mes', '2026-12', T + 60_000)).toEqual({ kpis: { ars: 5 } });
  });
  it('otro período, más de 24 h, texto roto o sin usuario: nada', () => {
    const s = mem();
    guardarCarga(s, 'pdm:v1:u1:mes', '2026-12', { a: 1 }, T);
    expect(leerGuardado(s, 'pdm:v1:u1:mes', '2026-11', T)).toBeNull();
    expect(leerGuardado(s, 'pdm:v1:u1:mes', '2026-12', T + 25 * 3600_000)).toBeNull();
    s.setItem('pdm:v1:u1:mes', '{roto');
    expect(leerGuardado(s, 'pdm:v1:u1:mes', '2026-12', T)).toBeNull();
    expect(leerGuardado(s, claveGuardada('', 'mes'), '2026-12', T)).toBeNull();
  });
  it('si el teléfono no tiene lugar o la carga es enorme, no falla y no guarda', () => {
    const lleno = {
      ...mem(),
      setItem: () => {
        throw new Error('QuotaExceeded');
      },
    };
    expect(() => guardarCarga(lleno, 'k', '2026-12', { a: 1 }, T)).not.toThrow();
    const s = mem();
    guardarCarga(s, 'k', '2026-12', { x: 'a'.repeat(2_100_000) }, T);
    expect(s.m.size).toBe(0);
    expect(() => leerGuardado(null, 'k', '2026-12', T)).not.toThrow();
  });
});

describe('opcionesVendedor: quién puede filtrar y por quién', () => {
  const datos = (/** @type {any} */ alcance, /** @type {string[]} */ vendedores = []) => ({
    alcance,
    clientes: vendedores.map((vendedor) => ({ vendedor })),
  });
  const IOANNIS = ['FEDERICO CASTELANELLI', 'GONZALO DE LA ROSA', 'IOANNIS PALKOUDAKIS'];

  it('interno: él primero y después sus parejas, aunque no hayan facturado', () => {
    const d = datos({ nacional: false, vendedor: null, vendedores: IOANNIS }, [IOANNIS[1]]);
    expect(opcionesVendedor(d, 'Ioannis Palkoudakis')).toEqual([
      'IOANNIS PALKOUDAKIS',
      'FEDERICO CASTELANELLI',
      'GONZALO DE LA ROSA',
    ]);
  });
  it('interno: no ofrece vendedores fuera de su alcance', () => {
    const d = datos({ nacional: false, vendedor: null, vendedores: IOANNIS }, ['PACHI']);
    expect(opcionesVendedor(d, 'IOANNIS PALKOUDAKIS')).not.toContain('PACHI');
  });
  it('interno: no ofrece a quien ya no vende, salvo que tenga facturación', () => {
    const alcance = {
      nacional: false,
      vendedor: null,
      vendedores: ['MARTIN BOIERO', 'PACHI', 'SANTIAGO ESTEBAN'],
    };
    expect(opcionesVendedor(datos(alcance), 'SANTIAGO ESTEBAN')).toEqual([
      'SANTIAGO ESTEBAN',
      'PACHI',
    ]);
    expect(opcionesVendedor(datos(alcance, ['MARTIN BOIERO']), 'SANTIAGO ESTEBAN')).toContain(
      'MARTIN BOIERO'
    );
  });
  it('vendedor: sin filtro, ve solo sus clientes', () => {
    const d = datos({ nacional: false, vendedor: 'PACHI', vendedores: null }, ['PACHI']);
    expect(opcionesVendedor(d, 'PACHI')).toEqual([]);
  });
  it('admin y gerente: todos los que facturaron, en orden', () => {
    const d = datos({ nacional: true, vendedor: null, vendedores: null }, [
      'PACHI',
      'DIEGO',
      'PACHI',
    ]);
    expect(opcionesVendedor(d, '')).toEqual(['DIEGO', 'PACHI']);
  });
  it('sin datos no hay opciones', () => {
    expect(opcionesVendedor(null, 'PACHI')).toEqual([]);
  });
});
