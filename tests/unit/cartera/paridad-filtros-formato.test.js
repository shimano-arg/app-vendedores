// Control del paso 1: filtros, orden y formato dan lo mismo que la versión original.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applyChipFilter, sortClientes } from '../../../src/shared/cartera/filtros';
import { fmtMoney } from '../../../src/shared/cartera/importes';
import * as dinero from '../../fixtures/cartera-original/cartera-money.js';
import { normalizeClienteRow } from '../../fixtures/cartera-original/cartera-vendor-core.js';
import * as filtro from '../../fixtures/cartera-original/cartera-vendor-filter.js';
import { FILAS } from '../../fixtures/cartera-original/filas.js';

const CLIENTES = FILAS.map(normalizeClienteRow);
const CHIPS = [
  'todos',
  'baseActiva90d',
  'dormidosVisita30d',
  'dormidosCompra90d',
  'nuncaVisitados',
  'nuncaCompraron',
  'desconocido',
];
const COLUMNAS = [
  'clientName',
  'diasSinVisitaPresencial',
  'diasSinContacto',
  'diasSinCompra',
  'facturado12M',
  'deudaAbierta',
];

describe('filtros y orden: original contra TypeScript', () => {
  it.each(CHIPS)('filtro %s', (chip) => {
    expect(applyChipFilter(CLIENTES, chip)).toStrictEqual(filtro.applyChipFilter(CLIENTES, chip));
  });

  it.each(
    COLUMNAS.flatMap((c) => [
      [c, 'asc'],
      [c, 'desc'],
    ])
  )('orden %s %s', (col, dir) => {
    expect(sortClientes(CLIENTES, col, dir)).toStrictEqual(filtro.sortClientes(CLIENTES, col, dir));
  });

  it('una lista que no es lista da vacío y ninguna función toca la original', () => {
    expect(applyChipFilter(null, 'todos')).toEqual([]);
    expect(sortClientes(undefined, 'clientName', 'asc')).toEqual([]);
    const congelada = Object.freeze(CLIENTES.slice());
    expect(() => sortClientes(congelada, 'clientName', 'asc')).not.toThrow();
    expect(applyChipFilter(congelada, 'todos')).not.toBe(congelada);
  });
});

describe('importes: original contra TypeScript', () => {
  it.each([
    0,
    -0,
    -0.3,
    -0.5,
    0.4,
    999,
    999.99,
    1000,
    999999,
    1e6,
    -950,
    -1234567.4,
    null,
    undefined,
    Number.NaN,
  ])('importe %s', (n) => expect(fmtMoney(n)).toBe(dinero.fmtMoney(n)));

  it('1000 importes al azar', () => {
    fc.assert(
      fc.property(fc.double({ min: -1e12, max: 1e12 }), (n) => fmtMoney(n) === dinero.fmtMoney(n)),
      { numRuns: 1000 }
    );
  });
});
