import { describe, it, expect } from 'vitest';
import {
  PlannerColumnEnum,
  PlannerCardSchema,
  PlannerQuerySchema,
  PlannerBoardSchema,
  computePlannerColumn,
} from '../src/planner.js';

describe('PlannerColumnEnum', () => {
  it('acepta las 5 columnas canónicas', () => {
    for (const col of ['lista_espera', 'oferta', 'ordenes', 'facturar', 'cobrado']) {
      expect(PlannerColumnEnum.safeParse(col).success).toBe(true);
    }
  });
  it('rechaza columna fuera del enum', () => {
    expect(PlannerColumnEnum.safeParse('confirmado').success).toBe(false);
  });
});

describe('PlannerQuerySchema', () => {
  it('acepta rango de fechas + vendedor + column', () => {
    const r = PlannerQuerySchema.safeParse({
      from: '2026-11-01',
      to: '2026-11-30',
      vendedor: 'vendedor-1',
      column: 'ordenes',
    });
    expect(r.success).toBe(true);
  });
  it('acepta query vacía (todos los filtros opcionales)', () => {
    expect(PlannerQuerySchema.safeParse({}).success).toBe(true);
  });
  it('rechaza from con formato inválido', () => {
    expect(PlannerQuerySchema.safeParse({ from: '11/01/2026' }).success).toBe(false);
  });
});

describe('PlannerCardSchema', () => {
  it('ok con card mínima válida', () => {
    const r = PlannerCardSchema.safeParse({
      pedidoId: 'ped-1',
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      state: 'confirmed',
      column: 'ordenes',
      docNum: 2000120,
      orderNumber: 100001,
      source: 'app',
      linesCount: 2,
      totalQtyOpen: 10,
      totalQtyInvoiced: 0,
      totalBrutoArs: 15000.5,
      hasBackorderLine: false,
      hasAsigLine: false,
      confirmedAt: '2026-11-30T12:00:00.000Z',
      createdAt: '2026-11-30T10:00:00.000Z',
      updatedAt: '2026-11-30T12:00:00.000Z',
    });
    expect(r.success).toBe(true);
  });
  it('rechaza totalBrutoArs negativo', () => {
    const r = PlannerCardSchema.safeParse({
      pedidoId: 'ped-1',
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      state: 'pending',
      column: 'lista_espera',
      docNum: null,
      orderNumber: null,
      source: 'app',
      linesCount: 1,
      totalQtyOpen: 1,
      totalQtyInvoiced: 0,
      totalBrutoArs: -100,
      hasBackorderLine: false,
      hasAsigLine: false,
      confirmedAt: null,
      createdAt: '2026-11-30T10:00:00.000Z',
      updatedAt: '2026-11-30T10:00:00.000Z',
    });
    expect(r.success).toBe(false);
  });
});

describe('computePlannerColumn (port de legacy v1037)', () => {
  it('Rule 1: línea con qtyInvoiced > 0 → facturar', () => {
    expect(
      computePlannerColumn({
        state: 'confirmed',
        docNum: 123,
        lines: [{ qtyInvoiced: 2 }],
      }),
    ).toBe('facturar');
  });
  it('Rule 1b: línea con estado invoiced → facturar', () => {
    expect(
      computePlannerColumn({
        state: 'confirmed',
        docNum: 123,
        lines: [{ estado: 'invoiced' }],
      }),
    ).toBe('facturar');
  });
  it('Rule 2: confirmed + docNum → ordenes', () => {
    expect(
      computePlannerColumn({
        state: 'confirmed',
        docNum: 456,
        lines: [{ estado: 'confirmed' }],
      }),
    ).toBe('ordenes');
  });
  it('Rule 3: confirmed sin docNum → oferta', () => {
    expect(
      computePlannerColumn({
        state: 'confirmed',
        docNum: null,
        lines: [{ estado: 'confirmed' }],
      }),
    ).toBe('oferta');
  });
  it('Rule 4: pending → lista_espera', () => {
    expect(
      computePlannerColumn({
        state: 'pending',
        docNum: null,
        lines: [{ estado: 'pending' }],
      }),
    ).toBe('lista_espera');
  });
  it('Rule 4: draft → lista_espera', () => {
    expect(
      computePlannerColumn({
        state: 'draft',
        docNum: null,
        lines: [],
      }),
    ).toBe('lista_espera');
  });
  it('facturar gana sobre ordenes (prioridad explícita)', () => {
    expect(
      computePlannerColumn({
        state: 'confirmed',
        docNum: 123,
        lines: [{ qtyInvoiced: 0 }, { qtyInvoiced: 1 }],
      }),
    ).toBe('facturar');
  });
});

describe('PlannerBoardSchema', () => {
  it('ok con board vacío', () => {
    const r = PlannerBoardSchema.safeParse({
      columns: {},
      total: 0,
      countByColumn: {},
      asOf: '2026-11-30T12:00:00.000Z',
    });
    expect(r.success).toBe(true);
  });
});
