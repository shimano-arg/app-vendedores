import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { esFotoVigente, fotoEsperada } from '../../../src/shared/cartera/foto';
import {
  filasVisibles,
  ordenarPor,
  TARJETAS,
  VENDEDORES,
  VISTA_INICIAL,
} from '../../../src/shared/cartera/vista';
import { prendidoPara } from '../../../src/shared/interruptores';

describe('foto vigente', () => {
  it.each([
    ['2026-12-26T06:59:59Z', '2026-12-25'], // 03:59 en Argentina
    ['2026-12-26T07:00:00Z', '2026-12-26'], // 04:00
    ['2026-12-27T02:30:00Z', '2026-12-26'], // 23:30 del 26
    ['2027-01-01T05:00:00Z', '2026-12-31'],
  ])('a las %s rige la foto del %s', (ahora, fecha) => {
    expect(fotoEsperada(new Date(ahora))).toBe(fecha);
  });

  it('una foto vieja, sin fecha o anterior al corte no sirve', () => {
    const ahora = new Date('2026-12-26T15:00:00Z');
    const doc = { snapshotDate: '2026-12-26', snapshotAt: '2026-12-26T07:00:12Z' };
    expect(esFotoVigente(doc, ahora)).toBe(true);
    expect(esFotoVigente({ ...doc, snapshotDate: '2026-12-25' }, ahora)).toBe(false);
    expect(esFotoVigente({}, ahora)).toBe(false);
    expect(esFotoVigente(doc, ahora, '2026-12-26T13:00:00Z')).toBe(false);
    expect(esFotoVigente(doc, ahora, '2026-12-26T07:00:00Z')).toBe(true);
    expect(esFotoVigente(doc, ahora, 'no es fecha')).toBe(true);
  });
});

describe('interruptor por usuario', () => {
  it.each([
    [true, 'u1', true],
    [['u1', 'u2'], 'u1', true],
    [['u2'], 'u1', false],
    [[], 'u1', false],
    [[undefined], undefined, false],
    [[null], null, false],
    ['true', 'u1', false],
    ['u1', 'u1', false],
    [1, 'u1', false],
    [undefined, 'u1', false],
    [false, 'u1', false],
  ])('%j para %s: %s', (valor, uid, esperado) => expect(prendidoPara(valor, uid)).toBe(esperado));
});

describe('vista', () => {
  const vieja = readFileSync('src/domains/cartera-vendor.js', 'utf8');

  it('mismas tarjetas y vendedores que la pantalla vieja', () => {
    const tarjetas = [...vieja.matchAll(/chip: '(\w+)', label: '([^']+)', color: '([^']+)'/g)];
    expect(TARJETAS.map((t) => [t.filtro, t.nombre, t.color])).toEqual(
      tarjetas.map((m) => m.slice(1, 4))
    );
    const lista = vieja.match(/VENDORS_WHITELIST = new Set\(\[([\s\S]*?)\]\)/)[1];
    expect([...VENDEDORES]).toEqual([...lista.matchAll(/'([^']+)'/g)].map((m) => m[1]));
  });

  it('orden: repetir columna invierte, columna nueva empieza de mayor a menor', () => {
    const una = ordenarPor(VISTA_INICIAL, 'diasSinCompra');
    expect(una.sentido).toBe('asc');
    expect(ordenarPor(una, 'diasSinCompra').sentido).toBe('desc');
    expect(ordenarPor(una, 'clientName')).toMatchObject({
      ordenPor: 'clientName',
      sentido: 'desc',
    });
  });

  it('busca por nombre sin distinguir mayúsculas y tolera clientes sin nombre', () => {
    const clientes = [{ clientName: 'Pesca Sur' }, { clientName: null }, { clientName: 'Norte' }];
    const ver = (busqueda) =>
      filasVisibles(clientes, { ...VISTA_INICIAL, busqueda }).map((c) => c.clientName);
    expect(ver('  PESCA ')).toEqual(['Pesca Sur']);
    expect(ver('   ')).toHaveLength(3);
    expect(ver('(')).toEqual([]);
  });
});
