// @ts-check
import { describe, expect, it } from 'vitest';
import { LOCALIDADES_CENTRO } from '../../functions/core/localidades-centro.js';
import {
  hoyArgentina,
  leerDatos,
  limpiarDescripcion,
  prepararArticulos,
  prepararClientes,
  prepararPendientes,
} from '../../functions/core/recomendados-datos.js';

const AHORA = Date.parse('2026-12-17T12:00:00Z');

describe('prepararClientes', () => {
  it('deja afuera bajas, empleados y clientes sin vendedor', () => {
    const b = {
      assignedVendor: 'Vendedor Uno',
      provincia: 'CHACO',
      sapValid: 'tYES',
      sapFrozen: 'tNO',
    };
    const r = prepararClientes([
      { ...b, cardCodeSap: 'C1', comercio: 'Casa Uno', localidad: 'X' },
      { ...b, cardCodeSap: 'C2', sapFrozen: 'tYES' },
      { ...b, cardCodeSap: 'C3', assignedVendor: '' },
      { ...b, cardCodeSap: 'C4', assignedVendor: 'EMPLEADO' },
      { ...b, cardCodeSap: 'C5', assignedVendor: 'ADMIN_x' },
    ]);
    expect(r.map((c) => c.cardCode)).toEqual(['C1']);
    expect(r[0]).toMatchObject({ vendedor: 'VENDEDOR UNO', nombre: 'Casa Uno', localidad: 'X' });
  });
});

describe('prepararArticulos', () => {
  const base = () => ({
    snapshot: {
      warehouseBreakdown: JSON.stringify({
        A1: { 11: 10, 20: 50 },
        b2: { 11: 4 },
        P1: { 11: 9 },
        PRE: { 11: 9 },
        SP: { 11: 9 },
      }),
      preLanzamientoBySku: JSON.stringify({ PRE: true }),
    },
    precios: { A1: 100, b2: 50, P1: 10, PRE: 10 },
    preciosTemporales: { A1: 1 },
    catalogo: [
      { code: 'A1', desc: 'Reel' },
      { code: 'B2', desc: 'Caña' },
      { code: 'P1', desc: 'Exhibidor', sub: 'POP' },
      { code: 'PRE', desc: 'Nuevo' },
      { code: 'SP', desc: 'Sin precio' },
    ],
    pedidos: /** @type {any[]} */ ([]),
    ahora: AHORA,
  });
  it('usa solo el depósito 11 y saca exhibición, prelanzamiento y sin precio', () => {
    expect(prepararArticulos(base())).toEqual([
      { sku: 'A1', desc: 'Reel', precio: 100, libre: 10 },
      { sku: 'B2', desc: 'Caña', precio: 50, libre: 4 },
    ]);
  });
  it('resta lo asignado vigente y no resta el backorder ni lo vencido', () => {
    const x = base();
    const l = (/** @type {any} */ o) => ({
      closedAt: null,
      createdAt: '2026-12-16T12:00:00Z',
      lines: [{ code: 'A1', qtyOpen: 3, ...o }],
    });
    x.pedidos = [
      l({ state: 'ASIG', asigAt: '2026-12-16T12:00:00Z' }),
      l({ state: 'ASIG', asigAt: '2026-11-01T12:00:00Z' }),
      l({ state: 'BO' }),
    ];
    expect(prepararArticulos(x).find((a) => a.sku === 'A1')?.libre).toBe(7);
  });
});

describe('prepararPendientes', () => {
  it('junta pedidos abiertos, espera abierta y ofertas de SAP', () => {
    const r = prepararPendientes({
      pedidos: [
        {
          clientCardCode: 'C1',
          closedAt: null,
          lines: [
            { code: 'a', state: 'BO', qtyOpen: 1 },
            { code: 'z', state: 'BO', qtyOpen: 0 },
            { code: 'y', state: 'invoiced', qtyOpen: 1 },
          ],
        },
        { clientCardCode: 'C1', closedAt: 'x', lines: [{ code: 'w', state: 'BO', qtyOpen: 1 }] },
      ],
      espera: [
        { clientCardCode: 'C1', items: [{ code: 'b' }] },
        { clientCardCode: 'C1', closedAt: 'x', items: [{ code: 'v' }] },
        { clientCardCode: 'C1', stage: 'consumed', items: [{ code: 'u' }] },
      ],
      snapshot: {
        backorderBySkuDetail: JSON.stringify({ c: { total: 2, porCliente: { C1: 2, C2: 0 } } }),
      },
    });
    expect([...(r.get('C1') || [])].sort()).toEqual(['A', 'B', 'C']);
    expect(r.has('C2')).toBe(false);
  });
});

describe('leerDatos', () => {
  it('si una fuente viene vacía corta con error y nunca escribe', async () => {
    const vacio = { get: async () => ({ docs: [], data: () => ({}) }) };
    const col = { ...vacio, where: () => vacio };
    const db = { doc: () => vacio, collection: () => col };
    await expect(leerDatos({ db, bq: { query: async () => [[]] }, ahora: AHORA })).rejects.toThrow(
      /vacía/
    );
  });
});

describe('auxiliares', () => {
  it('fecha argentina, descripciones y localidades', () => {
    expect(hoyArgentina(Date.parse('2026-12-17T02:00:00Z'))).toBe('2026-12-16');
    expect(limpiarDescripcion(`"""""Caña 7'0"""" (2.13m)"""`)).toBe(`Caña 7'0" (2.13m)`);
    expect(LOCALIDADES_CENTRO.length).toBeGreaterThan(250);
    for (const l of LOCALIDADES_CENTRO) {
      expect(l.lat).toBeLessThan(-20);
      expect(l.lng).toBeLessThan(-50);
    }
  });
});
