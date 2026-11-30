import { describe, it, expect } from 'vitest';
import {
  AsigAssignSchema,
  AsigReleaseSchema,
  WaitlistCreateSchema,
  WaitlistMaterializeSchema,
  RepartoCreateSchema,
  RepartoAddItemSchema,
  RepartoMarkDeliveredSchema,
  PedidoConfirmSchema,
  PedidoSourceEnum,
  PedidoLineaEstadoEnum,
} from '../src/transaccional.js';

describe('AsigAssignSchema', () => {
  it('ok con payload válido', () => {
    const r = AsigAssignSchema.safeParse({
      pedidoId: 'p1',
      pedidoLineaId: 'l1',
      sku: 'SKU-DEMO-001',
      qty: 5,
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.deposito).toBe('11');
  });

  it('rechaza qty negativa', () => {
    const r = AsigAssignSchema.safeParse({
      pedidoId: 'p1',
      pedidoLineaId: 'l1',
      sku: 'SKU-DEMO-001',
      qty: -1,
    });
    expect(r.success).toBe(false);
  });

  it('rechaza qty=0', () => {
    const r = AsigAssignSchema.safeParse({
      pedidoId: 'p1',
      pedidoLineaId: 'l1',
      sku: 'SKU-DEMO-001',
      qty: 0,
    });
    expect(r.success).toBe(false);
  });

  it('rechaza sku con formato inválido', () => {
    const r = AsigAssignSchema.safeParse({
      pedidoId: 'p1',
      pedidoLineaId: 'l1',
      sku: 'bad sku with spaces!',
      qty: 1,
    });
    expect(r.success).toBe(false);
  });
});

describe('AsigReleaseSchema', () => {
  it('ok con asigId', () => {
    expect(AsigReleaseSchema.safeParse({ asigId: 'a-1' }).success).toBe(true);
  });

  it('rechaza sin asigId', () => {
    expect(AsigReleaseSchema.safeParse({}).success).toBe(false);
  });
});

describe('WaitlistCreateSchema', () => {
  it('ok con items', () => {
    expect(
      WaitlistCreateSchema.safeParse({
        vendedorId: 'v-1',
        clienteId: 'c-1',
        items: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
      }).success,
    ).toBe(true);
  });

  it('rechaza items vacíos', () => {
    expect(
      WaitlistCreateSchema.safeParse({
        vendedorId: 'v-1',
        clienteId: 'c-1',
        items: [],
      }).success,
    ).toBe(false);
  });

  it('rechaza más de 200 items', () => {
    const items = Array.from({ length: 201 }, () => ({
      sku: 'SKU-DEMO-001',
      cantidad: 1,
      precioUnitario: 100,
    }));
    expect(
      WaitlistCreateSchema.safeParse({ vendedorId: 'v-1', clienteId: 'c-1', items }).success,
    ).toBe(false);
  });
});

describe('WaitlistMaterializeSchema', () => {
  it('ok', () => {
    expect(WaitlistMaterializeSchema.safeParse({ waitlistId: 'w-1' }).success).toBe(true);
  });

  it('rechaza waitlistId vacío', () => {
    expect(WaitlistMaterializeSchema.safeParse({ waitlistId: '' }).success).toBe(false);
  });
});

describe('RepartoCreateSchema', () => {
  it('acepta fechaSalida ISO date', () => {
    expect(RepartoCreateSchema.safeParse({ ruta: 'A', fechaSalida: '2026-11-30' }).success).toBe(true);
  });

  it('acepta fechaSalida ISO datetime', () => {
    expect(
      RepartoCreateSchema.safeParse({ ruta: 'A', fechaSalida: '2026-11-30T10:00:00Z' }).success,
    ).toBe(true);
  });

  it('rechaza ruta vacía', () => {
    expect(RepartoCreateSchema.safeParse({ ruta: '', fechaSalida: '2026-11-30' }).success).toBe(false);
  });
});

describe('RepartoAddItemSchema', () => {
  it('ok con qty positiva', () => {
    expect(
      RepartoAddItemSchema.safeParse({
        repartoId: 'r-1',
        stockAsignadoId: 'a-1',
        qtyAEntregar: 5,
      }).success,
    ).toBe(true);
  });

  it('rechaza qty 0', () => {
    expect(
      RepartoAddItemSchema.safeParse({
        repartoId: 'r-1',
        stockAsignadoId: 'a-1',
        qtyAEntregar: 0,
      }).success,
    ).toBe(false);
  });
});

describe('RepartoMarkDeliveredSchema', () => {
  it('ok', () => {
    expect(
      RepartoMarkDeliveredSchema.safeParse({
        repartoItemId: 'ri-1',
        qtyEntregada: 3,
      }).success,
    ).toBe(true);
  });

  it('rechaza qty negativa', () => {
    expect(
      RepartoMarkDeliveredSchema.safeParse({
        repartoItemId: 'ri-1',
        qtyEntregada: -1,
      }).success,
    ).toBe(false);
  });
});

describe('PedidoConfirmSchema', () => {
  it('body vacío ok', () => {
    expect(PedidoConfirmSchema.safeParse({}).success).toBe(true);
  });

  it('syncBatchId opcional string', () => {
    expect(PedidoConfirmSchema.safeParse({ syncBatchId: 'b-1' }).success).toBe(true);
  });
});

describe('Enums', () => {
  it('PedidoSourceEnum acepta valores conocidos', () => {
    expect(PedidoSourceEnum.safeParse('app').success).toBe(true);
    expect(PedidoSourceEnum.safeParse('sap').success).toBe(true);
    expect(PedidoSourceEnum.safeParse('asig').success).toBe(true);
    expect(PedidoSourceEnum.safeParse('waitlist').success).toBe(true);
    expect(PedidoSourceEnum.safeParse('reparto').success).toBe(true);
  });

  it('PedidoSourceEnum rechaza desconocido', () => {
    expect(PedidoSourceEnum.safeParse('xxx').success).toBe(false);
  });

  it('PedidoLineaEstadoEnum cubre todos los 7 estados', () => {
    for (const e of ['pending', 'confirmed', 'backorder', 'asig', 'invoiced', 'cancelled', 'recycled']) {
      expect(PedidoLineaEstadoEnum.safeParse(e).success).toBe(true);
    }
  });
});
