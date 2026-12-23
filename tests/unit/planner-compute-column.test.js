import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeColumn as serverComputeColumn } from '../../functions/core/planner-compute-column.js';
import { computeColumn as clientComputeColumn } from '../../src/domains/planner/compute-column.js';
import { computeColumnDeIndex } from './helpers/planner-tablero.js';

const implementations = [
  { name: 'server', fn: serverComputeColumn },
  { name: 'client', fn: clientComputeColumn },
  { name: 'index.html', fn: computeColumnDeIndex },
];

implementations.forEach(({ name, fn }) => {
  describe(`computeColumn (${name})`, () => {
    it('empty pedido → lista_espera', () => {
      expect(fn({})).toBe('lista_espera');
    });

    it('empty items array → lista_espera', () => {
      expect(fn({ items: [] })).toBe('lista_espera');
    });

    it('docNum only → oferta', () => {
      expect(fn({ transferidoSAP: { docNum: 12345 } })).toBe('oferta');
    });

    it('docNum + orderDocEntry → ordenes', () => {
      expect(fn({ transferidoSAP: { docNum: 12345, orderDocEntry: 678 } })).toBe('ordenes');
    });

    it('docNum + orderDocEntry + items with qtyInvoiced > 0 → facturar', () => {
      expect(
        fn({
          transferidoSAP: { docNum: 12345, orderDocEntry: 678 },
          items: [{ qtyInvoiced: 0 }, { qtyInvoiced: 5 }],
        })
      ).toBe('facturar');
    });

    it('paidStatus = partial → cobrado', () => {
      expect(fn({ paidStatus: 'partial' })).toBe('cobrado');
    });

    it('paidStatus = paid → cobrado', () => {
      expect(fn({ paidStatus: 'paid' })).toBe('cobrado');
    });

    // v1037 (2026-09-22): Rule 4 ('confirmado') removida. plannerStage='confirmado'
    // ya no se considera — el pedido cae en las siguientes reglas SAP-based.
    it('v1037: plannerStage = confirmado + docNum sin facturar → oferta (Rule 5)', () => {
      expect(
        fn({
          plannerStage: 'confirmado',
          transferidoSAP: { docNum: 12345 },
        })
      ).toBe('oferta');
    });

    // v1016 (2026-09-22): SAP facturó una línea → gana sobre plannerStage=confirmado.
    // Precedente BIANCHINI SAP:2000120 (qtyInvoiced=15/78u pero atascado en Confirmado).
    it('plannerStage = confirmado + lines qtyInvoiced>0 → facturar (SAP pisa drag)', () => {
      expect(
        fn({
          plannerStage: 'confirmado',
          transferidoSAP: { docNum: 2000120, orderDocEntry: 50699 },
          lines: [{ qtyInvoiced: 0 }, { qtyInvoiced: 15 }],
        })
      ).toBe('facturar');
    });

    it('plannerStage = confirmado + items qtyInvoiced>0 (legacy schema) → facturar', () => {
      expect(
        fn({
          plannerStage: 'confirmado',
          items: [{ qtyInvoiced: 3 }],
        })
      ).toBe('facturar');
    });

    it('plannerStage = cobrado_parcial overrides transfer → cobrado', () => {
      expect(
        fn({
          plannerStage: 'cobrado_parcial',
          transferidoSAP: { docNum: 12345 },
        })
      ).toBe('cobrado');
    });

    it('plannerStage = cobrado_full overrides transfer → cobrado', () => {
      expect(
        fn({
          plannerStage: 'cobrado_full',
          transferidoSAP: { docNum: 12345 },
        })
      ).toBe('cobrado');
    });

    it('plannerStage = null + docNum → oferta (fallthrough)', () => {
      expect(
        fn({
          plannerStage: null,
          transferidoSAP: { docNum: 12345 },
        })
      ).toBe('oferta');
    });

    it('docNum + items with qtyInvoiced === 0 → oferta (no move to facturar)', () => {
      expect(
        fn({
          transferidoSAP: { docNum: 12345 },
          items: [{ qtyInvoiced: 0 }],
        })
      ).toBe('oferta');
    });

    it('empty transferidoSAP object → lista_espera (no crash)', () => {
      expect(fn({ transferidoSAP: {} })).toBe('lista_espera');
    });

    // v1013 (2026-09-22): pedidos schema real es `lines`; `items` fallback.
    it('lines (schema real) with qtyInvoiced > 0 → facturar', () => {
      expect(
        fn({
          transferidoSAP: { docNum: 12345, orderDocEntry: 678 },
          lines: [{ qtyInvoiced: 0 }, { qtyInvoiced: 5 }],
        })
      ).toBe('facturar');
    });

    it('lines takes precedence over items when both present', () => {
      // lines vacio + items con invoiced → NO va a facturar (lines gana)
      expect(
        fn({
          transferidoSAP: { docNum: 12345 },
          lines: [],
          items: [{ qtyInvoiced: 5 }],
        })
      ).toBe('oferta');
    });
  });
});

// Columna Depósito: lo que sigue en NUR. Solo cuenta si se la pide.
const facturado = { transferidoSAP: { docNum: 1, orderDocEntry: 2 }, lines: [{ qtyInvoiced: 1 }] };
const cobrado = { ...facturado, paidStatus: 'paid' };
const enNur = { remito: '100', estado: 'preparado', pendiente: true };
const salio = { remito: '101', estado: 'despachado', pendiente: false };
const CON = { deposito: true };

implementations.forEach(({ name, fn }) => {
  describe(`computeColumn con Depósito (${name})`, () => {
    it.each([
      ['facturado sin remito en la planilla', facturado, 'facturar'],
      ['cobrado sin remito en la planilla', cobrado, 'cobrado'],
      ['facturado con remito sin salir', { ...facturado, depositoNur: [enNur] }, 'deposito'],
      ['cobrado con remito sin salir', { ...cobrado, depositoNur: [enNur] }, 'deposito'],
      [
        'cobrado a mano con remito sin salir',
        { ...facturado, plannerStage: 'cobrado_parcial', depositoNur: [enNur] },
        'deposito',
      ],
      ['despachado y cobrado', { ...cobrado, depositoNur: [salio] }, 'cobrado'],
      ['despachado sin cobrar', { ...facturado, depositoNur: [salio] }, 'facturar'],
      ['varios remitos, uno sin salir', { ...cobrado, depositoNur: [salio, enNur] }, 'deposito'],
      ['varios remitos, todos afuera', { ...facturado, depositoNur: [salio, salio] }, 'facturar'],
      [
        'sin facturar no puede estar en el depósito',
        { transferidoSAP: { docNum: 1 }, depositoNur: [enNur] },
        'oferta',
      ],
      ['dato con otra forma', { ...facturado, depositoNur: { pendiente: true } }, 'facturar'],
      ['lista con huecos', { ...facturado, depositoNur: [null] }, 'facturar'],
    ])('%s → %s', (_n, pedido, columna) => expect(fn(pedido, CON)).toBe(columna));

    it('usada en un map (segundo argumento numérico) no activa Depósito', () => {
      expect([{ ...facturado, depositoNur: [enNur] }].map(fn)).toEqual(['facturar']);
    });
  });
});

const pedidoAlAzar = fc.record(
  {
    plannerStage: fc.constantFrom(null, 'cobrado_parcial', 'cobrado_full', 'listo_facturar'),
    paidStatus: fc.constantFrom(null, 'partial', 'paid'),
    lines: fc.array(fc.record({ qtyInvoiced: fc.integer({ min: 0, max: 2 }) }), { maxLength: 2 }),
    transferidoSAP: fc.record({
      docNum: fc.constantFrom(null, 1),
      orderDocEntry: fc.constantFrom(null, 2),
    }),
    depositoNur: fc.array(fc.record({ pendiente: fc.boolean() }), { maxLength: 3 }),
  },
  { requiredKeys: [] }
);

it('las tres copias coinciden, y sin pedir Depósito el dato nuevo no cambia nada', () => {
  fc.assert(
    fc.property(pedidoAlAzar, (p) => {
      const { depositoNur: _n, ...sinDato } = p;
      for (const { fn } of implementations) {
        expect(fn(p)).toBe(clientComputeColumn(sinDato));
        expect(fn(p, { deposito: false })).toBe(clientComputeColumn(sinDato));
        expect(fn(p, CON)).toBe(clientComputeColumn(p, CON));
      }
    })
  );
});
