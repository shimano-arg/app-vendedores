import { describe, expect, it, vi } from 'vitest';
import { cambianReservas } from '../../functions/core/pedido-snapshot-core.js';
import {
  pedidosAbiertosConOferta,
  unaSolaLectura,
} from '../../functions/core/pedidos-abiertos-core.js';

// Datos ficticios.
const pedido = (extra, linea) => ({
  closedAt: null,
  clientCardCode: 'C1',
  transferidoSAP: { docEntry: 10 },
  createdAt: '2026-01-01T00:00:00Z',
  confirmedAt: '2026-01-02T00:00:00Z',
  lines: [{ code: 'SKU1', state: 'ASIG', qtyOpen: 2, asigAt: '2026-01-02T00:00:00Z', ...linea }],
  ...extra,
});

describe('cambianReservas', () => {
  it.each([
    ['importe de SAP', { sapDocTotal: 100, sapDocTotalSyncedAt: 'x' }],
    ['cobro', { paidStatus: 'paid', paidAmount: 5 }],
    ['número de la orden sin vincular', { transferidoSAP: { docEntry: 10, docNum: 5 } }],
  ])('%s: no recalcula', (_n, extra) => {
    expect(cambianReservas(pedido(), pedido(extra))).toBe(false);
  });

  it.each([
    ['cierre', { closedAt: 'x' }],
    ['cliente', { clientCardCode: 'C2' }],
    ['orden en SAP', { transferidoSAP: { docEntry: 10, orderDocEntry: 7 } }],
    ['envío a SAP', { transferidoSAP: null }],
    ['confirmación', { confirmedAt: '2026-01-03T00:00:00Z' }],
    ['fecha de alta', { createdAt: '2026-01-03T00:00:00Z' }],
  ])('%s: recalcula', (_n, extra) => {
    expect(cambianReservas(pedido(), pedido(extra))).toBe(true);
  });

  it.each([
    ['cantidad', { qtyOpen: 1 }],
    ['estado', { state: 'BO' }],
    ['producto', { code: 'SKU2' }],
    ['sin reserva', { asigReserva: false }],
    ['tránsito', { enTransito: true }],
    ['fecha de asignación', { asigAt: '2026-01-04T00:00:00Z' }],
    ['fecha de asignación en tránsito', { asigAtTransito: '2026-01-04T00:00:00Z' }],
    ['fecha de confirmación en tránsito', { confirmedAtTransito: '2026-01-04T00:00:00Z' }],
  ])('línea, %s: recalcula', (_n, linea) => {
    expect(cambianReservas(pedido(), pedido({}, linea))).toBe(true);
  });

  it('alta y baja del pedido: recalcula', () => {
    expect(cambianReservas(null, pedido())).toBe(true);
    expect(cambianReservas(pedido(), null)).toBe(true);
  });

  it('la misma fecha en otro formato no cuenta como cambio', () => {
    const ms = Date.parse('2026-01-02T00:00:00Z');
    expect(cambianReservas(pedido(), pedido({ confirmedAt: { toMillis: () => ms } }))).toBe(false);
  });
});

describe('pedidosAbiertosConOferta', () => {
  const armar = (error) => {
    const todos = { where: vi.fn(), get: vi.fn(async () => 'todos') };
    todos.where.mockReturnValue({
      get: async () => {
        if (error) throw error;
        return 'con oferta';
      },
    });
    return { fbDb: { collection: () => ({ where: () => todos }) } };
  };

  it('pide solo los que tienen oferta', async () => {
    expect(await pedidosAbiertosConOferta(armar())).toBe('con oferta');
  });

  it('si falta el índice lee todos', async () => {
    const e = Object.assign(new Error('requires an index'), { code: 9 });
    expect(await pedidosAbiertosConOferta(armar(e))).toBe('todos');
  });

  it('otro error se propaga', async () => {
    const e = Object.assign(new Error('caída'), { code: 14 });
    await expect(pedidosAbiertosConOferta(armar(e))).rejects.toThrow('caída');
  });
});

describe('unaSolaLectura', () => {
  it('lee una vez y reintenta si falló', async () => {
    const get = vi
      .fn()
      .mockRejectedValueOnce(new Error('caída'))
      .mockResolvedValue([{ id: 'p1' }]);
    const leer = unaSolaLectura({ collection: () => ({ where: () => ({ get }) }) });
    await expect(leer()).rejects.toThrow('caída');
    expect(await leer()).toHaveLength(1);
    expect(await leer()).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
