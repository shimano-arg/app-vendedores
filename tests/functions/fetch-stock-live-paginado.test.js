// @ts-check
/**
 * SAP Service Layer devuelve como máximo 20 registros por página. Con bloques
 * de 50, un pedido de 113 productos traía solo 53 en vivo (20+20+13) y el resto
 * usaba el último stock sincronizado.
 */
import { describe, expect, it, vi } from 'vitest';
import { fetchStockLiveCore } from '../../functions/core/fetch-stock-live-core.js';

const codigos = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => `SKU${i}`);

/** SAP simulado con tope por página. @param {number} tope @param {any} [opts] */
function sap(tope, opts = {}) {
  return vi.fn(async (/** @type {string} */ url) => {
    const u = new URL(url);
    const skip = Number(u.searchParams.get('$skip')) || 0;
    if (opts.falla && opts.falla(u, skip)) return { ok: false, status: 500 };
    const filtro = u.searchParams.get('$filter') || '';
    const skus = [...filtro.matchAll(/ItemCode eq '([^']+)'/g)].map((m) => m[1]);
    const fin = skip + tope;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        value: skus.slice(skip, fin).map((ItemCode) => ({
          ItemCode,
          ItemWarehouseInfoCollection: [{ WarehouseCode: '11', InStock: 7, Committed: 2 }],
        })),
        ...(opts.loop || fin < skus.length
          ? {
              'odata.nextLink': `Items?$filter=${encodeURIComponent(filtro)}&$skip=${opts.loop ? 0 : fin}`,
            }
          : {}),
      }),
    };
  });
}
const consultar = (/** @type {any} */ fetch, /** @type {string[]} */ skus) =>
  fetchStockLiveCore(
    /** @type {any} */ ({
      sapConfig: { url: 'https://sap.test', fetch },
      acquireSlCookie: async () => 'c',
      releaseSlCookie: () => {},
    }),
    { skus }
  );

describe('stock en vivo: SAP pagina de a 20', () => {
  it('113 productos → los 113 en vivo, en 6 consultas', async () => {
    const r = await consultar(sap(20), codigos(113));
    expect(r.skusLive).toHaveLength(113);
    expect(r.skusSnapshot).toEqual([]);
    expect(r.fisicoDep11.SKU112).toBe(5);
    expect(r.slRequests).toBe(6);
  });

  it('si SAP usa páginas más chicas, sigue el enlace a la siguiente', async () => {
    const fetch = sap(8);
    const r = await consultar(fetch, codigos(20));
    expect(r.skusLive).toHaveLength(20);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(r.slRequests).toBe(3);
    expect(String(fetch.mock.calls[1][0])).toMatch(/^https:\/\/sap\.test\/b1s\/v1\/Items\?/);
  });

  it('si falla una página, ese bloque usa el stock sincronizado y el resto queda en vivo', async () => {
    const falla = (/** @type {URL} */ u, /** @type {number} */ skip) =>
      skip > 0 && String(u).includes('SKU0%27');
    const r = await consultar(sap(15, { falla }), codigos(40));
    expect(r.snapshotFallback).toBe(false);
    expect(r.skusSnapshot).toEqual(codigos(20));
    expect(r.skusLive).toHaveLength(20);
  });

  it('un enlace que se repite no deja la consulta girando', async () => {
    const fetch = sap(20, { loop: true });
    const r = await consultar(fetch, codigos(3));
    expect(r.snapshotFallback).toBe(true);
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(10);
  });
});
