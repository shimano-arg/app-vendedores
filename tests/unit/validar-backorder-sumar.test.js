// @ts-check
// "Sumar" es una intención: al cambiar la entrega, las nuevas siguen sumadas.
import { describe, expect, it } from 'vitest';
import {
  atajos,
  cambiar,
  desestimarTodas,
  estadoInicial,
  salida,
} from '../../src/domains/validar-backorder.js';

/** Ya tiene 45, pide 10, hay 50 libres. */
const datos = (extra = {}) => ({
  clientName: 'CLIENTE DE EJEMPLO',
  repetidos: [
    {
      sku: 'CANA1',
      desc: 'Producto',
      p: 45,
      w: 0,
      x: 45,
      y: 10,
      eInicial: 0,
      libre: 50,
      asignadas: 0,
      posibleDuplicado: false,
      origenes: [{ pedidoId: 'a', fecha: '2026-09-01', qty: 45 }],
      ...extra,
    },
  ],
  otros: [],
  puedeBajar: { CANA1: true },
});
/** @param {any} estado */
const fila = (estado) => estado.repetidos[0];
/** @param {any} estado */
const sumar = (estado) => cambiar(estado, 'CANA1', atajos(fila(estado)).sumar);
/** @param {any} previas @param {any} [extra] */
const reabrir = (previas, extra) => estadoInicial(/** @type {any} */ (datos(extra)), previas);
const abrir = () => reabrir(undefined);

describe('Sumar y después cambiar la entrega', () => {
  it('propone x + y − e en cada cambio', () => {
    let s = sumar(abrir());
    expect(fila(s).q).toBe('55');
    s = cambiar(s, 'CANA1', { e: 20 });
    expect(fila(s).q).toBe('35');
    s = cambiar(s, 'CANA1', { e: 5 });
    expect(fila(s).q).toBe('50');
  });

  it('una entrega a medio escribir no pierde la intención', () => {
    let s = cambiar(sumar(abrir()), 'CANA1', { e: '' });
    expect(fila(s).q).toBe('');
    s = cambiar(s, 'CANA1', { e: 20 });
    expect(fila(s).q).toBe('35');
  });

  it('sin tocar Sumar sigue proponiendo x − e', () => {
    expect(fila(cambiar(abrir(), 'CANA1', { e: 20 })).q).toBe('25');
  });

  it('escribir la cantidad a mano la termina', () => {
    let s = cambiar(sumar(abrir()), 'CANA1', { q: 40 });
    s = cambiar(s, 'CANA1', { e: 5 });
    expect(fila(s).q).toBe('40');
    s = cambiar(cambiar(s, 'CANA1', { q: '' }), 'CANA1', { e: 20 });
    expect(fila(s).q).toBe('25');
  });

  it('desestimar, en la fila o en todas, la termina', () => {
    const s = sumar(abrir());
    const enFila = cambiar(s, 'CANA1', atajos(fila(s)).desestimar);
    expect(fila(cambiar(enFila, 'CANA1', { e: 20 })).q).toBe('25');
    expect(fila(cambiar(desestimarTodas(s), 'CANA1', { e: 20 })).q).toBe('25');
  });
});

describe('Sumar y reabrir con previas', () => {
  it('reconoce la intención por q = x + y − e', () => {
    const previas = salida(cambiar(sumar(abrir()), 'CANA1', { e: 20 }));
    const s = reabrir(previas);
    expect(fila(s)).toMatchObject({ e: '20', q: '35' });
    expect(fila(cambiar(s, 'CANA1', { e: 10 })).q).toBe('45');
  });

  it('si bajó el stock, corregir la entrega mantiene las nuevas', () => {
    const previas = salida(cambiar(sumar(abrir()), 'CANA1', { e: 20 }));
    const s = reabrir(previas, { libre: 8 });
    expect(s.cambiaron).toBe(true);
    expect(fila(cambiar(s, 'CANA1', { e: 8 })).q).toBe('47');
  });

  it('una cantidad escrita a mano sigue siendo a mano', () => {
    const previas = { decisiones: [{ sku: 'CANA1', e: 20, q: 30, xVisto: 45 }], otros: [] };
    expect(fila(cambiar(reabrir(previas), 'CANA1', { e: 10 })).q).toBe('30');
  });
});
