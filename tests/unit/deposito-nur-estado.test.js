import { describe, expect, it } from 'vitest';
import {
  estadoDe,
  estaPendiente,
  resumenPedido,
} from '../../functions/core/deposito-nur-estado-core.js';

const D = '2026-12-22T03:00:00.000Z';
const E = '2026-12-23T03:00:00.000Z';

describe('estadoDe: una prueba por fila de la tabla', () => {
  it.each([
    ['Entregado', { setup: 'PENDIENTE', despachadoEl: D, entregadoEl: E }, 'entregado'],
    ['Entregado sin fecha de despacho', { setup: '', entregadoEl: E }, 'entregado'],
    ['Despachado', { setup: 'PREPARADO', despachadoEl: D }, 'despachado'],
    ['DESPACHADO sin fecha es listo para retirar', { setup: 'DESPACHADO' }, 'listo_retirar'],
    ['Preparado', { setup: ' Preparado ' }, 'preparado'],
    ['Pendiente', { setup: 'pendiente' }, 'pendiente'],
    ['vacío', { setup: '' }, null],
    ['desconocido', { setup: 'EN PAUSA' }, null],
  ])('%s', (_n, fila, esperado) => expect(estadoDe(fila).estado).toBe(esperado));
  it('solo un valor escrito y desconocido se marca para el registro', () => {
    expect(estadoDe({ setup: 'EN PAUSA' }).desconocido).toBe('EN PAUSA');
    expect(estadoDe({ setup: '' }).desconocido).toBe(undefined);
    expect(estadoDe({ setup: 'EN PAUSA', despachadoEl: D }).desconocido).toBe(undefined);
  });
});

const salida = (estado, x = {}) => ({
  estado,
  recibidoEl: null,
  despachadoEl: null,
  entregadoEl: null,
  ...x,
});
const remito = (n, s, segunda = null) => ({ remito: n, salida: s, segundaSalida: segunda });

describe('estaPendiente', () => {
  it('DESPACHADO de SETUP sin fecha sigue en el depósito', () =>
    expect(estaPendiente(remito('1', salida('listo_retirar')))).toBe(true));
  it('con despacho o entrega ya salió', () => {
    expect(estaPendiente(remito('1', salida('despachado', { despachadoEl: D })))).toBe(false);
    expect(estaPendiente(remito('1', salida('entregado', { entregadoEl: E })))).toBe(false);
  });
  it('vuelve al depósito si la segunda salida no salió', () =>
    expect(
      estaPendiente(remito('1', salida('despachado', { despachadoEl: D }), salida('preparado')))
    ).toBe(true));
  it('estado desconocido sin fechas sigue en el depósito', () =>
    expect(estaPendiente(remito('1', salida(null)))).toBe(true));
});

describe('resumenPedido', () => {
  it('ordena por remito y muestra la salida más atrasada de cada uno', () => {
    expect(
      resumenPedido([
        remito('200', salida('entregado', { entregadoEl: E })),
        remito(
          '100',
          salida('despachado', { despachadoEl: D }),
          salida('pendiente', { recibidoEl: E })
        ),
      ])
    ).toEqual([
      {
        remito: '100',
        estado: 'pendiente',
        recibidoEl: E,
        despachadoEl: null,
        entregadoEl: null,
        pendiente: true,
      },
      {
        remito: '200',
        estado: 'entregado',
        recibidoEl: null,
        despachadoEl: null,
        entregadoEl: E,
        pendiente: false,
      },
    ]);
  });
});
