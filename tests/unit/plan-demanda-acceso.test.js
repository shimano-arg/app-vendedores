// @ts-check
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  accesoPlanDemanda,
  normalizarConfigPlan,
} from '../../functions/core/plan-demanda-acceso.js';

const PRENDIDO = { plan_demanda_enabled: true };
const NADA = { entra: false, carga: false, veTodo: false, compras: false };

describe('accesoPlanDemanda', () => {
  it('con el interruptor apagado no entra nadie', () => {
    expect(accesoPlanDemanda({ flags: {}, rol: 'admin', vendedor: '' })).toEqual(NADA);
    expect(
      accesoPlanDemanda({ flags: { plan_demanda_enabled: 'true' }, rol: 'vendedor', vendedor: 'X' })
    ).toEqual(NADA);
  });
  it('vendedor con clave carga', () => {
    expect(
      accesoPlanDemanda({ flags: PRENDIDO, rol: 'vendedor', vendedor: 'Vendedor Uno' })
    ).toEqual({ entra: true, carga: true, veTodo: false, compras: false });
  });
  it('vendedor sin clave no entra', () => {
    expect(accesoPlanDemanda({ flags: PRENDIDO, rol: 'vendedor', vendedor: ' ' })).toEqual(NADA);
  });
  it('interno carga', () => {
    expect(
      accesoPlanDemanda({ flags: PRENDIDO, rol: 'interno', vendedor: 'Vendedor Dos' })
    ).toEqual({
      entra: true,
      carga: true,
      veTodo: false,
      compras: false,
    });
  });
  it('admin y gerente ven todo y no cargan', () => {
    for (const rol of ['admin', 'gerente'])
      expect(accesoPlanDemanda({ flags: PRENDIDO, rol, vendedor: 'X' })).toEqual({
        entra: true,
        carga: false,
        veTodo: true,
        compras: true,
      });
  });
  it('viewer no entra', () => {
    expect(accesoPlanDemanda({ flags: PRENDIDO, rol: 'viewer', vendedor: 'X' })).toEqual(NADA);
  });
});

describe('normalizarConfigPlan', () => {
  it('valores por defecto', () => {
    expect(normalizarConfigPlan({})).toEqual({
      horizonteMeses: 12,
      pausado: false,
      administracion: [],
    });
    expect(normalizarConfigPlan(undefined)).toEqual({
      horizonteMeses: 12,
      pausado: false,
      administracion: [],
    });
  });
  it('horizonte fuera de rango vuelve a 12', () => {
    for (const h of [0, 30, 'x'])
      expect(normalizarConfigPlan({ horizonteMeses: h }).horizonteMeses).toBe(12);
    expect(normalizarConfigPlan({ horizonteMeses: 18 }).horizonteMeses).toBe(18);
  });
  it('pausado solo con true exacto y administración como lista de textos', () => {
    expect(normalizarConfigPlan({ pausado: 'si' }).pausado).toBe(false);
    expect(normalizarConfigPlan({ pausado: true }).pausado).toBe(true);
    expect(normalizarConfigPlan({ administracion: ['u1', 3, ''] }).administracion).toEqual(['u1']);
  });
});

describe('espejo', () => {
  it('la copia de la app es igual', () => {
    const leer = (/** @type {string} */ f) =>
      readFileSync(f, 'utf8').replace(/Espejo exacto en \S+/, '');
    expect(leer('src/pure/plan-demanda-acceso.js')).toBe(
      leer('functions/core/plan-demanda-acceso.js')
    );
  });
});
