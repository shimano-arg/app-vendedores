import { describe, it, expect } from 'vitest';
import {
  VendedorSchema,
  ClienteSchema,
  PedidoCreateSchema,
  PedidoLineaSchema,
  StockSnapshotSchema,
} from '../src/index';

describe('VendedorSchema', () => {
  it('acepta un vendedor valido', () => {
    const parsed = VendedorSchema.safeParse({
      id: 'vendedor-1',
      nombre: 'Vendedor 1',
      email: 'v1@example.test',
      zona: 'CABA',
      activo: true,
    });
    expect(parsed.success).toBe(true);
  });

  it('rechaza email invalido', () => {
    const parsed = VendedorSchema.safeParse({
      id: 'v1',
      nombre: 'Vendedor 1',
      email: 'not-an-email',
      zona: null,
      activo: true,
    });
    expect(parsed.success).toBe(false);
  });

  it('acepta email null', () => {
    const parsed = VendedorSchema.safeParse({
      id: 'v1',
      nombre: 'Vendedor 1',
      email: null,
      zona: null,
      activo: true,
    });
    expect(parsed.success).toBe(true);
  });
});

describe('ClienteSchema', () => {
  it('rechaza cuit de longitud erronea', () => {
    const parsed = ClienteSchema.safeParse({
      id: 'cli-1',
      cardCode: 'C00001',
      razonSocial: 'Cliente A',
      cuit: '123',
      provincia: null,
      localidad: null,
      vendedorId: null,
    });
    expect(parsed.success).toBe(false);
  });

  it('acepta cuit null', () => {
    const parsed = ClienteSchema.safeParse({
      id: 'cli-1',
      cardCode: null,
      razonSocial: 'Cliente A',
      cuit: null,
      provincia: 'Buenos Aires',
      localidad: 'CABA',
      vendedorId: 'vendedor-1',
    });
    expect(parsed.success).toBe(true);
  });
});

describe('PedidoLineaSchema', () => {
  it('rechaza cantidad cero', () => {
    const parsed = PedidoLineaSchema.safeParse({
      sku: 'SKU-001',
      cantidad: 0,
      precioUnitario: 100,
    });
    expect(parsed.success).toBe(false);
  });

  it('rechaza precio negativo', () => {
    const parsed = PedidoLineaSchema.safeParse({
      sku: 'SKU-001',
      cantidad: 1,
      precioUnitario: -1,
    });
    expect(parsed.success).toBe(false);
  });
});

describe('PedidoCreateSchema', () => {
  it('requiere al menos una linea', () => {
    const parsed = PedidoCreateSchema.safeParse({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [],
    });
    expect(parsed.success).toBe(false);
  });

  it('acepta pedido valido con 1 linea', () => {
    const parsed = PedidoCreateSchema.safeParse({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-001', cantidad: 2, precioUnitario: 100.5 }],
    });
    expect(parsed.success).toBe(true);
  });
});

describe('StockSnapshotSchema', () => {
  it('aplica default 0 para libreTransito', () => {
    const parsed = StockSnapshotSchema.safeParse({
      sku: 'SKU-001',
      deposito: '11',
      libre: 10,
      reservado: 2,
      asOf: new Date().toISOString(),
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.libreTransito).toBe(0);
    }
  });
});
