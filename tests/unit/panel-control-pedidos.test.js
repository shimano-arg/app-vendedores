// @ts-nocheck
import { describe, expect, it } from 'vitest';
import { resumenPedidos } from '../../src/domains/panel-control-textos.js';

const AHORA = Date.parse('2026-12-22T19:30:00Z');
const dias = (n) => new Date(AHORA - n * 864e5).toISOString();
let n = 0;
const ped = (lines, extra) => ({
  _fsId: `p${++n}`,
  clientCardCode: 'C1',
  stage: 'confirmed',
  createdAt: dias(10),
  lines,
  ...extra,
});
const l = (state, qtyOpen, code = 'A') => ({ state, qtyOpen, qty: 9, code });

describe('resumenPedidos', () => {
  it('cada pedido abierto cae en un solo grupo y los grupos suman el total', () => {
    const r = resumenPedidos(
      [
        ped([l('BO', 2)]),
        ped([l('BO', 2), l('confirmed', 1, 'B')]),
        ped([l('ASIG', 1)]),
        ped([l('BO', 5)], { createdAt: dias(91) }),
        ped([l('confirmed', 0)]),
        ped([l('BO', 1)], { stage: 'pending' }),
        ped([l('BO', 7)], { closedAt: dias(1) }),
      ],
      AHORA
    );
    expect(r).toMatchObject({
      abiertos: 6,
      sinConfirmar: 1,
      porEntregar: 2,
      esperando: 1,
      soloVencido: 1,
      sinNada: 1,
    });
    expect(r.sinConfirmar + r.porEntregar + r.esperando + r.soloVencido + r.sinNada).toBe(6);
  });

  it('separa el backorder vigente del vencido a los 90 días', () => {
    const r = resumenPedidos(
      [
        ped([l('BO', 2, 'a'), l('BO', 3, 'B')], { createdAt: dias(90) }),
        ped([l('BO', 4, 'A')], { clientCardCode: 'C2' }),
        ped([l('BO', 5)], { createdAt: dias(91), clientCardCode: 'C3' }),
        ped([l('BO', 100)], { closedAt: dias(1) }),
      ],
      AHORA
    );
    expect(r.backorder).toEqual({ unidades: 9, clientes: 2, productos: 2 });
    expect(r.vencido).toEqual({ unidades: 5, clientes: 1, pedidos: 1 });
  });

  it('usa la cantidad del pedido si falta la abierta, y acepta fechas de Firestore', () => {
    const r = resumenPedidos(
      [
        ped([{ state: 'BO', qty: 3, code: 'A' }], {
          createdAt: { toDate: () => new Date(dias(100)) },
        }),
      ],
      AHORA
    );
    expect(r.vencido.unidades).toBe(3);
  });

  it('sin fecha cuenta como vigente, igual que el cálculo de stock', () => {
    expect(resumenPedidos([ped([l('BO', 3)], { createdAt: null })], AHORA).backorder.unidades).toBe(
      3
    );
  });

  it('repetidos: solo en pedidos abiertos que ya están en SAP', () => {
    const doble = [l('confirmed', 1), l('BO', 2, 'a')];
    const enSap = { transferidoSAP: { via: 'cf_auto' } };
    const r = resumenPedidos(
      [
        ped(doble, { ...enSap, orderNumber: 10 }),
        ped(doble, { ...enSap, orderNumber: 11, closedAt: dias(1) }),
        ped(doble, { orderNumber: 12 }),
      ],
      AHORA
    );
    expect(r.repetidos).toEqual(['10']);
  });

  it('tolera datos vacíos', () => {
    expect(resumenPedidos(undefined, AHORA).abiertos).toBe(0);
    expect(resumenPedidos([null, { stage: 'confirmed' }], AHORA).sinNada).toBe(1);
  });
});
