// @ts-check
import { describe, expect, it } from 'vitest';
import {
  leerDatosEnsayo,
  prepararOrdenesCompra,
  prepararReferencia,
  stockLibrePorSku,
} from '../../functions/core/plan-demanda-datos.js';
import { prepararArticulos } from '../../functions/core/recomendados-datos.js';

const AHORA = Date.parse('2026-12-17T12:00:00Z');

const asignado = (/** @type {string} */ code, /** @type {number} */ qty) => ({
  closedAt: null,
  createdAt: '2026-12-16T12:00:00Z',
  lines: [{ code, qtyOpen: qty, state: 'ASIG', asigAt: '2026-12-16T12:00:00Z' }],
});

describe('prepararReferencia', () => {
  it('suma por vendedor, artículo y mes y deja el neto negativo', () => {
    const r = prepararReferencia([
      { vendedor_key: 'VENDEDOR_UNO', item_code: 'a1', mes: '2026-09', uds: 5 },
      { vendedor_key: 'Vendedor Uno', item_code: 'A1', mes: '2026-09', uds: -7 },
    ]);
    expect(r.get('VENDEDOR_UNO__A1')).toEqual({ '2026-09': -2 });
  });
});

describe('prepararOrdenesCompra', () => {
  const fila = (/** @type {any} */ o) => ({
    doc_num: 1,
    doc_date: '2026-10-01',
    deposito: '02',
    sku: 'A1',
    pendiente: 10,
    cantidad: 10,
    cantidad_inventario: 10,
    ship: null,
    req: '2027-02-01',
    pos: null,
    pro: '2028-12-25',
    ...o,
  });
  it('el relleno 25/12/2028 cae a la fecha pedida', () => {
    const r = prepararOrdenesCompra([fila({})]);
    expect(r.get('A1')?.[0].fechaLlegada).toBe('2027-02-01');
  });
  it('marca la unidad distinta', () => {
    const r = prepararOrdenesCompra([fila({ cantidad_inventario: 120 })]);
    expect(r.get('A1')?.[0].unidadDistinta).toBe(true);
  });
  it('agrupa por artículo', () => {
    const r = prepararOrdenesCompra([fila({}), fila({ doc_num: 2 }), fila({ sku: 'b2' })]);
    expect(r.get('A1')).toHaveLength(2);
    expect(r.get('B2')).toHaveLength(1);
  });
});

describe('stockLibrePorSku', () => {
  const entrada = () => ({
    snapshot: {
      warehouseBreakdown: JSON.stringify({ A1: { 11: 10 }, B2: { 11: 4 }, C3: { 20: 9 } }),
    },
    pedidos: [asignado('A1', 3)],
    ahora: AHORA,
  });
  it('depósito 11 menos lo asignado', () => {
    const r = stockLibrePorSku(entrada());
    expect(r.get('A1')).toBe(7);
    expect(r.get('B2')).toBe(4);
    expect(r.get('C3')).toBe(0);
  });
  it('da lo mismo que Pedidos recomendados', () => {
    const x = entrada();
    const rec = prepararArticulos({
      ...x,
      precios: { A1: 100 },
      preciosTemporales: {},
      catalogo: [{ code: 'A1', desc: 'Reel' }],
    });
    expect(stockLibrePorSku(x).get('A1')).toBe(rec.find((a) => a.sku === 'A1')?.libre);
  });
});

describe('leerDatosEnsayo', () => {
  /** @param {{ referencia?: any[], catalogo?: any[] }} o */
  const dobles = (o = {}) => {
    /** @type {Record<string, any>} */
    const docs = {
      'app_config/stock_snapshot': {
        warehouseBreakdown: JSON.stringify({ A1: { 11: 5 } }),
        preLanzamientoBySku: JSON.stringify({}),
      },
    };
    /** @type {Record<string, any[]>} */
    const cols = {
      pedidos: [],
      product_catalog: [
        {
          items: o.catalogo ?? [
            { code: 'A1', desc: 'Reel' },
            { code: 'Z9', desc: 'Otro' },
          ],
        },
      ],
      roles: [
        { role: 'vendedor', vendor: 'Vendedor Uno' },
        { role: 'viewer', vendor: 'Otro Lector' },
      ],
    };
    const snap = (/** @type {any[]} */ arr) => ({ docs: arr.map((d) => ({ data: () => d })) });
    const db = {
      doc: (/** @type {string} */ ruta) => ({ get: async () => ({ data: () => docs[ruta] }) }),
      collection: (/** @type {string} */ n) => {
        const q = { get: async () => snap(cols[n] || []), where: () => q };
        return q;
      },
    };
    const bq = {
      query: async (/** @type {any} */ { query }) => {
        if (query.includes('planDemanda:referencia'))
          return [
            o.referencia ?? [
              { vendedor_key: 'VENDEDOR_UNO', item_code: 'A1', mes: '2026-09', uds: 3 },
            ],
          ];
        return [[]];
      },
    };
    return { db, bq };
  };
  it('sin referencia corta con error', async () => {
    const { db, bq } = dobles({ referencia: [] });
    await expect(
      leerDatosEnsayo({ db, bq, ahora: AHORA, vendedores: ['VENDEDOR_UNO'] })
    ).rejects.toThrow('plan-demanda: la fuente "referencia" vino vacía');
  });
  it('un artículo del catálogo sin stock da libre 0', async () => {
    const { db, bq } = dobles();
    const d = await leerDatosEnsayo({ db, bq, ahora: AHORA, vendedores: ['VENDEDOR_UNO'] });
    expect(d.stockLibre.get('Z9')).toBe(0);
    expect(d.stockLibre.get('A1')).toBe(5);
  });
  it('junta las claves de vendedores de la app, normalizadas', async () => {
    const { db, bq } = dobles();
    const d = await leerDatosEnsayo({ db, bq, ahora: AHORA, vendedores: ['VENDEDOR_UNO'] });
    expect([...d.clavesApp]).toEqual(['VENDEDOR_UNO']);
    expect(d.hoy).toBe('2026-12-17');
  });
});
