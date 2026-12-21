// @ts-check
import { describe, expect, it } from 'vitest';
import {
  avisoTarde,
  buscarArticulos,
  mensajeError,
  mesesTarde,
  nombreMes,
  sumarMesesVista,
  textoEstado,
  validarCantidad,
  validarPlazo,
} from '../../src/pure/plan-demanda-vista.js';

describe('validarCantidad', () => {
  it('vacío es cero y un entero vale', () => {
    expect(validarCantidad('')).toEqual({ ok: true, valor: 0 });
    expect(validarCantidad('  ')).toEqual({ ok: true, valor: 0 });
    expect(validarCantidad('30')).toEqual({ ok: true, valor: 30 });
    expect(validarCantidad(' 99999 ')).toEqual({ ok: true, valor: 99999 });
  });
  it('rechaza decimales, negativos, letras, notación y lo que se pasa del tope', () => {
    for (const t of ['1.5', '1,5', '-3', 'abc', '1e3', '100000'])
      expect(validarCantidad(t)).toEqual({
        ok: false,
        mensaje: 'Poné un número entero, sin puntos ni comas',
      });
  });
});

describe('buscarArticulos', () => {
  const PRODUCTOS = [
    { code: 'STR3000', desc: 'Stradic 3000 FM' },
    { code: 'CÑA1', desc: 'Caña Señuelo' },
  ];
  it('busca por varias palabras sin importar tildes', () => {
    expect(buscarArticulos(PRODUCTOS, 'stra 3000', new Set())).toEqual([
      { code: 'STR3000', desc: 'Stradic 3000 FM', enPlan: false },
    ]);
    expect(buscarArticulos(PRODUCTOS, 'sénuelo', new Set()).map((x) => x.code)).toEqual(['CÑA1']);
  });
  it('con menos de dos letras no busca', () => {
    expect(buscarArticulos(PRODUCTOS, 's', new Set())).toEqual([]);
  });
  it('marca lo que ya está en el plan', () => {
    expect(buscarArticulos(PRODUCTOS, 'stradic', new Set(['STR3000']))[0].enPlan).toBe(true);
  });
  it('nunca más de 30', () => {
    const muchos = Array.from({ length: 50 }, (_, i) => ({ code: `R${i}`, desc: 'Reel' }));
    expect(buscarArticulos(muchos, 'reel', new Set())).toHaveLength(30);
  });
});

describe('textos', () => {
  it('estado del guardado en hora de Argentina', () => {
    expect(textoEstado('guardado', Date.parse('2026-12-20T13:42:00Z'))).toBe('✓ Guardado 10:42');
    expect(textoEstado('guardando')).toBe('Guardando…');
    expect(textoEstado('error')).toBe('No se guardó, tocá para reintentar');
    expect(textoEstado('quieto')).toBe('');
  });
  it('nombre corto del mes', () => {
    expect(nombreMes('2027-09')).toBe('Sep 27');
    expect(nombreMes('2027-01')).toBe('Ene 27');
  });
  it('mensajes de error', () => {
    expect(mensajeError({ code: 'functions/permission-denied' })).toBe(
      'La sección está apagada por ahora o no tenés acceso'
    );
    expect(mensajeError({ code: 'resource-exhausted' })).toBe(
      'Muchos cambios seguidos: esperá un minuto'
    );
    expect(mensajeError({ code: 'functions/not-found' })).toBe(
      'Ese artículo no está en el catálogo'
    );
    expect(mensajeError(new Error('x'))).toBe('No se pudo conectar. Probá de nuevo');
  });
});

describe('plazo y meses tarde', () => {
  const H = (desde) => Array.from({ length: 12 }, (_, k) => sumarMesesVista(desde, k));
  it('suma meses cruzando el año', () => {
    expect(sumarMesesVista('2027-11', 3)).toBe('2028-02');
    expect(sumarMesesVista('2027-11', -12)).toBe('2026-11');
  });
  it('meses a los que ya no se llega', () => {
    expect([...mesesTarde('2026-12-20', 2, H('2027-01'))]).toEqual(['2027-01']);
    expect([...mesesTarde('2027-11-30', 3, H('2027-12'))]).toEqual(['2027-12', '2028-01']);
    expect([...mesesTarde('2027-01-31', 1, H('2027-02'))]).toEqual([]);
    expect([...mesesTarde('2026-12-20', null, H('2027-01'))]).toEqual([]);
  });
  it('texto del aviso', () => {
    expect(avisoTarde(4, '2026-12-20')).toBe(
      '⚠ Este artículo tarda 4 meses en llegar: lo que pongas antes de Abr 27 puede no llegar.'
    );
  });
  it('con un mes, en singular', () => {
    expect(avisoTarde(1, '2026-12-20')).toBe(
      '⚠ Este artículo tarda 1 mes en llegar: lo que pongas antes de Ene 27 puede no llegar.'
    );
  });
  it('valida el plazo', () => {
    expect(validarPlazo('')).toEqual({ ok: true, valor: null });
    expect(validarPlazo(' 4 ')).toEqual({ ok: true, valor: 4 });
    for (const t of ['0', '25', '2.5', 'x'])
      expect(validarPlazo(t)).toEqual({ ok: false, mensaje: 'Poné meses enteros, de 1 a 24' });
  });
});
