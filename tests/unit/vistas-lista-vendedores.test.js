// @ts-check
// Las vistas con lista fija de vendedores descartan sin aviso a quien no figura:
// al dar de alta un vendedor hay que sumarlo acá y en las vistas.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const leer = (/** @type {string} */ ruta) =>
  readFileSync(new URL(`../../${ruta}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sinComentarios = (/** @type {string} */ sql) => sql.replace(/--[^\n]*/g, '');

const VENDEDORES = [
  'GONZALO DE LA ROSA',
  'MAURICIO GIL',
  'IOANNIS PALKOUDAKIS',
  'SANTIAGO ESTEBAN',
  'FEDERICO CASTELANELLI',
  'MARTIN BOIERO',
  'PACHI',
  'JONATHAN',
];

describe('vistas con lista fija de vendedores', () => {
  for (const vista of ['v_targets', 'v_facturado_cobrado_deuda_por_vendedor']) {
    it(`${vista} incluye a todos los vendedores`, () => {
      const sql = sinComentarios(leer(`bigquery/etapa0/nueva/${vista}.sql`));
      const lista = sql.match(/\bIN \(\s*('GONZALO[^)]*)\)/)?.[1] ?? '';
      expect([...lista.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()).toEqual(
        [...VENDEDORES].sort()
      );
    });
  }

  it('v_deuda_por_vendedor incluye a todos menos a PACHI, que se sacó a propósito', () => {
    const sql = sinComentarios(leer('bigquery/etapa0/nueva/v_deuda_por_vendedor.sql'));
    const lista = sql.match(/\bIN \(\s*('GONZALO[^)]*)\)/)?.[1] ?? '';
    expect([...lista.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()).toEqual(
      VENDEDORES.filter((v) => v !== 'PACHI').sort()
    );
  });

  it('v_targets da a cada vendedor un código distinto y un nombre', () => {
    const sql = sinComentarios(leer('bigquery/etapa0/nueva/v_targets.sql'));
    const codigos = [...sql.matchAll(/WHEN '([^']+)'\s+THEN (\d+)/g)];
    const nombres = [...sql.matchAll(/WHEN '([^']+)'\s+THEN '([^']+)'/g)];
    expect(codigos.map((m) => m[1]).sort()).toEqual([...VENDEDORES].sort());
    expect(new Set(codigos.map((m) => m[2])).size).toBe(VENDEDORES.length);
    expect(nombres.map((m) => m[2].toUpperCase()).sort()).toEqual([...VENDEDORES].sort());
  });

  it('apply_v_targets.py extrae de views.sql la vista completa', () => {
    const patron = leer('scripts/apply_v_targets.py').match(/re\.search\(r'(.+)', VIEWS\)/)?.[1];
    const extraido = leer('bigquery/views.sql').match(new RegExp(String(patron)))?.[1];
    expect(extraido).toBe(leer('bigquery/etapa0/nueva/v_targets.sql').trimEnd());
  });
});
