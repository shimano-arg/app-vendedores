// @ts-check
import { describe, expect, it, vi } from 'vitest';
import { correrReferenciaPlan } from '../../functions/core/plan-demanda-nocturno-core.js';
import { RATE_LIMITS } from '../../functions/core/rate-limit-core.js';
import { SINCRONIZACIONES } from '../../src/pure/sync-status.js';
import { makeDb } from '../fixtures/firestore-falso.js';

const AHORA = Date.parse('2026-12-20T07:30:00Z');

/** Lote simple sobre la base falsa: aplica todo al confirmar. */
function conLotes(/** @type {any} */ fbDb) {
  fbDb.batch = () => {
    /** @type {(() => Promise<void>)[]} */
    const ops = [];
    return {
      set: (/** @type {any} */ ref, /** @type {any} */ d, /** @type {any} */ opc) =>
        ops.push(async () =>
          ref.set(opc?.merge ? { ...((await ref.get()).data() || {}), ...d } : d)
        ),
      delete: (/** @type {any} */ ref) => ops.push(() => ref.delete()),
      commit: async () => {
        for (const f of ops) await f();
      },
    };
  };
  return fbDb;
}

/** @param {{ filas?: any[], previos?: Record<string, any>, config?: any, plazos?: any[], articulos?: Record<string, any> }} o */
function armar({ filas, previos = {}, config = {}, plazos = [], articulos = {} } = {}) {
  /** @type {Record<string, Record<string, any>>} */
  const estado = {
    app_config: {
      plan_demanda_config: config,
      stock_snapshot: { warehouseBreakdown: { A1: { 11: 20, 12: 5 }, B2: { 11: 3 } } },
    },
    pedidos: {},
    plan_demanda_referencia: { ...previos },
    plan_demanda_articulos: { ...articulos },
    product_catalog: {
      chunk_0: {
        items: [
          { code: 'A1', desc: 'Reel uno' },
          { code: 'B2', desc: 'Caña dos' },
        ],
      },
    },
  };
  const db = conLotes(makeDb(estado).fbDb);
  const bq = {
    query: vi.fn(async (/** @type {any} */ q) => {
      if (String(q.query).includes('planDemanda:plazos')) return [plazos];
      if (!String(q.query).includes('planDemanda:referencia'))
        throw new Error('consulta inesperada');
      return [
        filas ?? [
          { vendedor_key: 'VENDEDOR_UNO', item_code: 'A1', mes: '2026-03', uds: 4 },
          { vendedor_key: 'VENDEDOR_UNO', item_code: 'A1', mes: '2026-04', uds: 2 },
          { vendedor_key: 'VENDEDOR_DOS', item_code: 'B2', mes: '2026-03', uds: 1 },
        ],
      ];
    }),
  };
  return { estado, db, bq, correr: () => correrReferenciaPlan({ db, bq, ahora: AHORA }) };
}

describe('correrReferenciaPlan', () => {
  it('escribe la referencia por vendedor y artículo y el stock libre', async () => {
    const { estado, correr, bq } = armar();
    const r = await correr();
    expect(r.ok).toBe(true);
    const ref = estado.plan_demanda_referencia;
    expect(ref.VENDEDOR_UNO__A1).toMatchObject({
      vendorKey: 'VENDEDOR_UNO',
      itemCode: 'A1',
      porMes: { '2026-03': 4, '2026-04': 2 },
      calculadoAt: AHORA,
    });
    expect(ref.VENDEDOR_DOS__B2.porMes).toEqual({ '2026-03': 1 });
    expect(ref._stock).toEqual({ porSku: { A1: 20, B2: 3 }, calculadoAt: AHORA });
    expect(bq.query.mock.calls[0][0].params).toEqual({ desde: '2025-12-01', vendedores: [] });
  });
  it('borra lo que ya no está, pero no el stock', async () => {
    const { estado, correr } = armar({
      previos: { VIEJO__X1: { porMes: {} }, _stock: { porSku: {} } },
    });
    await correr();
    expect(estado.plan_demanda_referencia.VIEJO__X1).toBeUndefined();
    expect(estado.plan_demanda_referencia._stock).toBeDefined();
  });
  it('si vienen muchos menos pares que antes, no toca nada', async () => {
    /** @type {Record<string, any>} */
    const previos = {};
    for (let i = 0; i < 100; i++) previos[`V__S${i}`] = { porMes: { '2026-01': 1 } };
    const filas = Array.from({ length: 10 }, (_, i) => ({
      vendedor_key: 'V',
      item_code: `N${i}`,
      mes: '2026-03',
      uds: 1,
    }));
    const { estado, correr } = armar({ previos, filas });
    const r = await correr();
    expect(r).toMatchObject({ ok: false });
    expect(r.detalle).toContain('cantidad sospechosa');
    expect(Object.keys(estado.plan_demanda_referencia)).toHaveLength(100);
    expect(estado.plan_demanda_referencia.V__N0).toBeUndefined();
  });
  it('si BigQuery no trae nada, no borra la referencia anterior', async () => {
    const { estado, correr } = armar({
      previos: { V__S1: { porMes: { '2026-01': 1 } } },
      filas: [],
    });
    const r = await correr();
    expect(r.ok).toBe(false);
    expect(estado.plan_demanda_referencia.V__S1).toBeDefined();
  });
  it('calcula el plazo sugerido sin pisar el plazo de compras', async () => {
    const plazos = [
      { sku: 'A1', doc_date: '2026-01-10', req: '2026-03-10' },
      { sku: 'A1', doc_date: '2026-02-01', req: '2026-06-01' },
      { sku: 'B2', doc_date: '2026-01-10', req: '2026-02-10' },
      { sku: 'ZZ', doc_date: '2026-01-10', req: '2026-05-10' },
    ];
    const { estado, correr } = armar({
      plazos,
      articulos: {
        A1: { itemCode: 'A1', plazoMeses: 6 },
        B2: { itemCode: 'B2', plazoSugerido: 1 },
      },
    });
    const r = await correr();
    expect(r.ok).toBe(true);
    expect(r.detalle).toContain('1 plazos sugeridos');
    expect(estado.plan_demanda_articulos.A1).toEqual({
      itemCode: 'A1',
      plazoMeses: 6,
      plazoSugerido: 3,
    });
    expect(estado.plan_demanda_articulos.B2).toEqual({ itemCode: 'B2', plazoSugerido: 1 });
    expect(estado.plan_demanda_articulos.ZZ).toBeUndefined();
  });
  it('si falla la consulta de plazos, la referencia se actualiza igual y la corrida avisa', async () => {
    const { estado, correr, bq } = armar();
    const original = bq.query.getMockImplementation();
    bq.query.mockImplementation(async (/** @type {any} */ q) => {
      if (String(q.query).includes('planDemanda:plazos')) throw new Error('tope de bytes');
      return original(q);
    });
    const r = await correr();
    expect(r.ok).toBe(false);
    expect(r.detalle).toContain('plazos sugeridos fallaron');
    expect(estado.plan_demanda_referencia.VENDEDOR_UNO__A1.porMes).toEqual({
      '2026-03': 4,
      '2026-04': 2,
    });
    expect(estado.plan_demanda_referencia._stock).toBeDefined();
  });
  it('saltea los códigos del catálogo que no sirven como id', async () => {
    const { estado, correr } = armar({
      plazos: [
        { sku: 'A1', doc_date: '2026-01-10', req: '2026-03-10' },
        { sku: 'X/Y', doc_date: '2026-01-10', req: '2026-03-10' },
      ],
    });
    estado.product_catalog.chunk_0.items.push({ code: 'X/Y', desc: 'Raro' });
    const r = await correr();
    expect(r.ok).toBe(true);
    expect(estado.plan_demanda_articulos.A1.plazoSugerido).toBe(2);
    expect(Object.keys(estado.plan_demanda_articulos)).toEqual(['A1']);
  });
  it('en pausa no consulta nada', async () => {
    const { correr, bq } = armar({ config: { pausado: true } });
    expect(await correr()).toEqual({ ok: true, detalle: 'en pausa' });
    expect(bq.query).not.toHaveBeenCalled();
  });
});

describe('conexiones', () => {
  it('límite de uso de planDemandaCF', () => {
    expect(RATE_LIMITS.planDemandaCF).toEqual({ threshold: 600, windowMs: 3600000 });
  });
  it('fila del panel', () => {
    expect(SINCRONIZACIONES.find((s) => s.clave === 'plan_demanda')).toMatchObject({
      nombre: 'Plan de demanda (referencia)',
      cadaMin: 1440,
    });
  });
});
