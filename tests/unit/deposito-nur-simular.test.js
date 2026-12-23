import { describe, expect, it } from 'vitest';
import { simular } from '../../scripts/deposito-nur/simular-core.mjs';

const hojas = {
  seguimiento: [
    ['', '', '', 'STATUS SISTEMA', '', 'CIC'],
    ['Categoria', 'Numero Pedido', 'Fecha y hora recepcion', 'Estado', 'Fecha', 'Fecha conforme'],
    ['F', '100001', '20/12/2026', 'PREPARADO', '', ''],
    ['F', '100002', '01/11/2026', 'DESPACHADO', '', ''],
    ['F', '100003', '20/12/2026', 'DESPACHADO', '21/12/2026', ''],
    ['B', '100004', '20/12/2026', 'PENDIENTE', '', ''],
    ['F', '100005', '20/12/2026', 'RARO', '', ''],
  ],
  entregas: [['Remito', 'Despacho inicial', 'Entrega final', 'Transportista final']],
};
const pedido = (factura, x = {}) => ({
  stage: 'confirmed',
  invoicedAmount: 100,
  lines: [{ code: 'X', qty: 1, qtyInvoiced: 1 }],
  sapLinkage: { appliedInvoiceDocEntries: [factura] },
  ...x,
});
const correr = () =>
  simular({
    hojas,
    pedidos: [pedido(1), pedido(2, { paidStatus: 'paid', paidAmount: 100 }), pedido(3), pedido(99)],
    remitosSap: [
      { remito: '100001', factura: '1' },
      { remito: '100002', factura: '2' },
      { remito: '100003', factura: '3' },
      { remito: '100004', factura: '4' },
    ],
    ahora: Date.UTC(2026, 11, 23),
  });

describe('simulación de Depósito', () => {
  it('cuenta lo que pasa desde Facturado y desde Cobrado, sin perder pedidos', () => {
    const r = correr();
    expect(r.pasan).toEqual({
      'facturar → deposito': { pedidos: 1, importe: 100 },
      'cobrado → deposito': { pedidos: 1, importe: 100 },
    });
    expect(r.despues.facturar.pedidos).toBe(2);
    expect(r.totalCoincide).toBe(true);
  });
  it('informa lo que no se pudo enlazar, lo raro y lo viejo', () => {
    const r = correr();
    expect(r).toMatchObject({ remitos: 5, remitosBike: 1, remitosSinFactura: 1, masDe30Dias: 1 });
    expect(r.problemas).toEqual({ 'estado desconocido: RARO': 1 });
  });
  it('si falta una columna, dice cuál', () => {
    const rotas = { ...hojas, seguimiento: [hojas.seguimiento[0], ['Categoria']] };
    expect(() => simular({ hojas: rotas, pedidos: [], remitosSap: [], ahora: 0 })).toThrow(
      /Numero Pedido/
    );
  });
});
