// @ts-check
/**
 * v1649 (2026-12-13) — tests pure fn buildVirtualRepartoCards.
 */
import { describe, expect, it } from 'vitest';
import {
  buildVirtualRepartoCards,
  isVirtualIngreso,
  separarIngresosVigentes,
  VIRTUAL_INGRESO_ID_PREFIX,
  VIRTUAL_INGRESO_SOURCE,
} from '../../src/pure/reparto-virtual.js';

function makePedido(overrides = {}) {
  return Object.assign(
    {
      _fsId: 'ped-1',
      cardCode: 'C001',
      clientName: 'Cliente Uno',
      clientLocality: 'CABA',
      clientProvince: 'CABA',
      createdAt: '2026-12-01T10:00:00Z',
      closedAt: null,
      transferidoSAP: null,
      lines: [{ code: 'SKU-A', qty: 5, state: 'BO' }],
    },
    overrides
  );
}

describe('buildVirtualRepartoCards — casos básicos', () => {
  it('T1 pedidos vacíos → []', () => {
    expect(buildVirtualRepartoCards([], new Set())).toEqual([]);
    expect(buildVirtualRepartoCards(null, new Set())).toEqual([]);
    expect(buildVirtualRepartoCards(undefined, new Set())).toEqual([]);
  });

  it('T2 SKU con BO sin ingreso activo → card virtual', () => {
    const r = buildVirtualRepartoCards([makePedido()], new Set());
    expect(r).toHaveLength(1);
    expect(r[0]._virtual).toBe(true);
    expect(r[0]._id).toBe(VIRTUAL_INGRESO_ID_PREFIX + 'SKU-A');
    expect(r[0].sku).toBe('SKU-A');
    expect(r[0].qtyIngresada).toBe(0);
    expect(r[0].source).toBe(VIRTUAL_INGRESO_SOURCE);
    expect(r[0].clientesBO).toHaveLength(1);
    expect(r[0].clientesBO[0].qtyBackorder).toBe(5);
    expect(r[0].clientesCount).toBe(1);
  });

  it('T3 SKU con ingreso activo → NO se duplica (se saltea)', () => {
    const r = buildVirtualRepartoCards([makePedido()], new Set(['SKU-A']));
    expect(r).toEqual([]);
  });

  it('T4 Set case-insensitive via normalización upper', () => {
    const r = buildVirtualRepartoCards(
      [makePedido({ lines: [{ code: 'sku-a', qty: 3, state: 'BO' }] })],
      ['SKU-A']
    );
    expect(r).toEqual([]);
  });
});

describe('buildVirtualRepartoCards — skip rules', () => {
  it('T10 pedido sin _fsId se saltea', () => {
    const r = buildVirtualRepartoCards([makePedido({ _fsId: null })], new Set());
    expect(r).toEqual([]);
  });

  it('T11 pedido con closedAt se saltea', () => {
    const r = buildVirtualRepartoCards(
      [makePedido({ closedAt: '2026-12-10T00:00:00Z' })],
      new Set()
    );
    expect(r).toEqual([]);
  });

  it('T12 pedido ya enviado a SAP con BO pendiente se incluye (igual que Backorder)', () => {
    const r = buildVirtualRepartoCards(
      [makePedido({ transferidoSAP: { docNum: 999 } })],
      new Set()
    );
    expect(r).toHaveLength(1);
    expect(r[0].clientesBO[0].qtyBackorder).toBe(5);
  });

  it('T13 línea con state !== BO se saltea', () => {
    const r = buildVirtualRepartoCards(
      [makePedido({ lines: [{ code: 'SKU-A', qty: 5, state: 'ASIG' }] })],
      new Set()
    );
    expect(r).toEqual([]);
  });

  it('T14 línea con qty <= 0 se saltea', () => {
    const r = buildVirtualRepartoCards(
      [makePedido({ lines: [{ code: 'SKU-A', qty: 0, state: 'BO' }] })],
      new Set()
    );
    expect(r).toEqual([]);
  });

  it('T15 prefiere qtyOpen sobre qty (shape real globalPedidos)', () => {
    const r = buildVirtualRepartoCards(
      [makePedido({ lines: [{ code: 'SKU-A', qty: 10, qtyOpen: 3, state: 'BO' }] })],
      new Set()
    );
    expect(r).toHaveLength(1);
    expect(r[0].clientesBO[0].qtyBackorder).toBe(3);
  });

  it('T16 qtyOpen=0 saltea aunque qty>0 (línea ya resuelta)', () => {
    const r = buildVirtualRepartoCards(
      [makePedido({ lines: [{ code: 'SKU-A', qty: 10, qtyOpen: 0, state: 'BO' }] })],
      new Set()
    );
    expect(r).toEqual([]);
  });

  it('T17 fallback a qty cuando no viene qtyOpen', () => {
    const r = buildVirtualRepartoCards(
      [makePedido({ lines: [{ code: 'SKU-A', qty: 7, state: 'BO' }] })],
      new Set()
    );
    expect(r).toHaveLength(1);
    expect(r[0].clientesBO[0].qtyBackorder).toBe(7);
  });
});

describe('buildVirtualRepartoCards — agregación multi-cliente', () => {
  it('T20 2 pedidos mismo SKU → 1 card con 2 clientesBO', () => {
    const pedidos = [
      makePedido({ _fsId: 'p1', cardCode: 'C001', clientName: 'Uno' }),
      makePedido({
        _fsId: 'p2',
        cardCode: 'C002',
        clientName: 'Dos',
        lines: [{ code: 'SKU-A', qty: 8, state: 'BO' }],
      }),
    ];
    const r = buildVirtualRepartoCards(pedidos, new Set());
    expect(r).toHaveLength(1);
    expect(r[0].sku).toBe('SKU-A');
    expect(r[0].clientesBO).toHaveLength(2);
    expect(r[0].clientesCount).toBe(2);
    expect(r[0].clientesBO.map((c) => c.clientName).sort()).toEqual(['Dos', 'Uno']);
    expect(r[0].clientesBO.reduce((s, c) => s + c.qtyBackorder, 0)).toBe(13);
  });

  it('T21 1 pedido con 2 líneas BO distintas → 2 cards (1 por SKU)', () => {
    const p = makePedido({
      lines: [
        { code: 'SKU-A', qty: 5, state: 'BO' },
        { code: 'SKU-B', qty: 3, state: 'BO' },
      ],
    });
    const r = buildVirtualRepartoCards([p], new Set());
    expect(r).toHaveLength(2);
    expect(r.map((x) => x.sku).sort()).toEqual(['SKU-A', 'SKU-B']);
  });

  it('T22 mezcla ingresos activos: solo virtual para los que NO están en el Set', () => {
    const p = makePedido({
      lines: [
        { code: 'SKU-A', qty: 5, state: 'BO' },
        { code: 'SKU-B', qty: 3, state: 'BO' },
      ],
    });
    const r = buildVirtualRepartoCards([p], new Set(['SKU-A']));
    expect(r).toHaveLength(1);
    expect(r[0].sku).toBe('SKU-B');
  });

  it('T23 preserva lineIndex correcto cuando hay líneas intercaladas', () => {
    const p = makePedido({
      lines: [
        { code: 'OTRO', qty: 1, state: 'ASIG' },
        { code: 'SKU-A', qty: 5, state: 'BO' },
      ],
    });
    const r = buildVirtualRepartoCards([p], new Set());
    expect(r).toHaveLength(1);
    expect(r[0].clientesBO[0].lineIndex).toBe(1);
  });
});

describe('isVirtualIngreso', () => {
  it('T30 reconoce el flag _virtual', () => {
    expect(isVirtualIngreso({ _virtual: true })).toBe(true);
    expect(isVirtualIngreso({ _virtual: false })).toBe(false);
    expect(isVirtualIngreso({})).toBe(false);
    expect(isVirtualIngreso(null)).toBe(false);
    expect(isVirtualIngreso(undefined)).toBe(false);
  });
});

describe('separarIngresosVigentes (v1656)', () => {
  const t = (id, detectedAt) => ({ _id: id, sku: 'abc', source: 'dep12', detectedAt });
  const d = (id, detectedAt) => ({ _id: id, sku: 'ABC', detectedAt });
  const ids = (r) => [r.vigentes.map((i) => i._id), r.ocultos.map((i) => i._id)];

  it('tránsito en 0: no muestra ninguno, aunque estén repetidos', () => {
    expect(ids(separarIngresosVigentes([t('a', '1'), t('b', '2')], () => 0))).toEqual([
      [],
      ['a', 'b'],
    ]);
  });

  it('repetidos: queda el más nuevo de cada depósito', () => {
    const r = separarIngresosVigentes(
      [t('a', '1'), t('b', '2'), d('c', '3'), d('e', '1')],
      () => 4
    );
    expect(ids(r)).toEqual([
      ['b', 'c'],
      ['a', 'e'],
    ]);
  });

  it('con el stock sin cargar no oculta tránsito', () => {
    expect(ids(separarIngresosVigentes([t('a', '1')], () => null))).toEqual([['a'], []]);
  });
});
