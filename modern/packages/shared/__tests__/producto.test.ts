import { describe, it, expect } from 'vitest';
import {
  ProductoSchema,
  ProductoQuerySchema,
  ProductoListResponseSchema,
  FIXTURE_PRODUCTOS,
  MarcaEnum,
} from '../src/index';

describe('ProductoSchema', () => {
  it('acepta producto valido completo', () => {
    const parsed = ProductoSchema.safeParse({
      sku: 'SKU-DEMO-001',
      nombre: 'Reel Demo 1000',
      marca: 'SHIMANO',
      familia: 'Pesca',
      subfamilia: 'Reeles',
      precioLista: 125000,
      moneda: 'ARS',
      activo: true,
    });
    expect(parsed.success).toBe(true);
  });

  it('aplica default moneda=ARS y activo=true', () => {
    const parsed = ProductoSchema.safeParse({
      sku: 'SKU-001',
      nombre: 'X',
      marca: null,
      familia: null,
      subfamilia: null,
      precioLista: 1,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.moneda).toBe('ARS');
      expect(parsed.data.activo).toBe(true);
    }
  });

  it('rechaza SKU vacio', () => {
    const parsed = ProductoSchema.safeParse({
      sku: '',
      nombre: 'X',
      marca: null,
      familia: null,
      subfamilia: null,
      precioLista: 1,
    });
    expect(parsed.success).toBe(false);
  });

  it('rechaza precio negativo', () => {
    const parsed = ProductoSchema.safeParse({
      sku: 'SKU-001',
      nombre: 'X',
      marca: null,
      familia: null,
      subfamilia: null,
      precioLista: -1,
    });
    expect(parsed.success).toBe(false);
  });

  it('acepta marca null para pre-clasificados', () => {
    const parsed = ProductoSchema.safeParse({
      sku: 'SKU-001',
      nombre: 'X',
      marca: null,
      familia: 'Pesca',
      subfamilia: null,
      precioLista: 1,
    });
    expect(parsed.success).toBe(true);
  });

  it('MarcaEnum solo acepta valores definidos', () => {
    expect(MarcaEnum.safeParse('SHIMANO').success).toBe(true);
    expect(MarcaEnum.safeParse('BIKE').success).toBe(true);
    expect(MarcaEnum.safeParse('INVENTADA').success).toBe(false);
  });
});

describe('ProductoQuerySchema', () => {
  it('aplica defaults limit=50 offset=0', () => {
    const parsed = ProductoQuerySchema.safeParse({});
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.limit).toBe(50);
      expect(parsed.data.offset).toBe(0);
    }
  });

  it('coerce limit/offset desde string (querystring)', () => {
    const parsed = ProductoQuerySchema.safeParse({ limit: '10', offset: '20' });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.limit).toBe(10);
      expect(parsed.data.offset).toBe(20);
    }
  });

  it('rechaza limit > 200', () => {
    const parsed = ProductoQuerySchema.safeParse({ limit: '9999' });
    expect(parsed.success).toBe(false);
  });

  it('transform activo string a boolean', () => {
    const t = ProductoQuerySchema.safeParse({ activo: 'true' });
    const f = ProductoQuerySchema.safeParse({ activo: 'false' });
    expect(t.success).toBe(true);
    expect(f.success).toBe(true);
    if (t.success) expect(t.data.activo).toBe(true);
    if (f.success) expect(f.data.activo).toBe(false);
  });
});

describe('ProductoListResponseSchema', () => {
  it('valida respuesta paginada', () => {
    const parsed = ProductoListResponseSchema.safeParse({
      data: FIXTURE_PRODUCTOS.slice(0, 2),
      total: FIXTURE_PRODUCTOS.length,
      limit: 2,
      offset: 0,
    });
    expect(parsed.success).toBe(true);
  });
});

describe('FIXTURE_PRODUCTOS', () => {
  it('todos los fixtures son validos contra el schema', () => {
    for (const p of FIXTURE_PRODUCTOS) {
      const parsed = ProductoSchema.safeParse(p);
      expect(parsed.success).toBe(true);
    }
  });

  it('hay al menos 1 SKU activo y 1 inactivo (cobertura edge cases)', () => {
    expect(FIXTURE_PRODUCTOS.some((p) => p.activo)).toBe(true);
    expect(FIXTURE_PRODUCTOS.some((p) => !p.activo)).toBe(true);
  });
});
