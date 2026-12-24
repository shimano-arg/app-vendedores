// @ts-nocheck
/**
 * Envío a SAP desde el navegador (automático y manual) con un código que SAP
 * tiene en minúsculas. SAP distingue mayúsculas: 'GLF-TEST26BLUE' da 404.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { codigoComoEnSap } from '../../src/pure/sap-item-code.js';
import {
  flush,
  H,
  pedido,
  resetHarness,
  setupBrowserHarness,
  startListener,
} from './audit/helpers/sap-browser-harness.js';

const STOCK = { 'GLF-Test26Blue': true, NORMAL1: true };
const REAL = 'GLF-Test26Blue';
const lineas = [
  { code: 'GLF-TEST26BLUE', qty: 8, precio: 10, state: 'confirmed' },
  { code: 'NORMAL1', qty: 2, precio: 10, state: 'confirmed' },
];
let precheckReal;

beforeAll(async () => {
  await setupBrowserHarness();
  // El arnés reemplaza preCheckStockWhs11: traemos el real de otra instancia.
  const src = readFileSync('src/domains/sap-service-layer.js', 'utf-8');
  const w = {};
  new Function('window', 'sapGetProductCode', src)(w, (c) => codigoComoEnSap(c, STOCK));
  precheckReal = w.sapSL.preCheckStockWhs11;
});
beforeEach(() => {
  resetHarness();
  globalThis.sapGetProductCode = (c) => codigoComoEnSap(c, STOCK);
  const pedidas = [];
  H.consultas = pedidas;
  globalThis.sapSL.fetchWithSession = async (path) => {
    const url = decodeURIComponent(path);
    const codes = Array.from(url.matchAll(/ItemCode eq '([^']+)'/g)).map((m) => m[1]);
    pedidas.push(...codes);
    if (!codes.length) return { ok: false, status: 404 };
    return {
      ok: true,
      body: {
        value: codes
          .filter((c) => c in STOCK)
          .map((c) => ({
            ItemCode: c,
            ItemWarehouseInfoCollection: [{ WarehouseCode: '11', InStock: 150, Committed: 0 }],
          })),
      },
    };
  };
  globalThis.sapSL.preCheckStockWhs11 = precheckReal;
});

describe('codigoComoEnSap', () => {
  it('traduce solo los códigos con minúsculas', () => {
    expect(codigoComoEnSap('GLF-TEST26BLUE', STOCK)).toBe(REAL);
    expect(codigoComoEnSap('NORMAL1', STOCK)).toBe('NORMAL1');
    expect(codigoComoEnSap('NO-EXISTE', STOCK)).toBe('NO-EXISTE');
  });
  it('si existen las dos versiones gana la de mayúsculas', () => {
    expect(codigoComoEnSap('AB', { Ab: true, AB: true })).toBe('AB');
  });
  it('sin foto de stock devuelve el mismo código', () => {
    expect(codigoComoEnSap('AB', null)).toBe('AB');
  });
  it('se actualiza cuando llega otra foto de stock', () => {
    expect(codigoComoEnSap('AB', { AB: true })).toBe('AB');
    expect(codigoComoEnSap('AB', { Ab: true })).toBe('Ab');
  });
});

describe('navegador → SAP', () => {
  it('control de stock: consulta el código real y responde en mayúsculas', async () => {
    const r = await globalThis.sapSL.preCheckStockWhs11(['GLF-TEST26BLUE', 'NORMAL1']);
    expect(H.consultas).toEqual([REAL, 'NORMAL1']);
    expect(r.availabilityMap.get('GLF-TEST26BLUE').available).toBe(150);
  });
  it('envío automático manda el código real', async () => {
    H.store.set('p1', pedido({ lines: lineas }));
    startListener();
    await flush();
    expect(H.createCalls).toHaveLength(1);
    expect(H.createCalls[0].DocumentLines.map((d) => d.ItemCode)).toEqual([REAL, 'NORMAL1']);
  });
  it('envío manual manda el código real y no avisa falta de stock', async () => {
    H.store.set('p1', pedido({ lines: lineas }));
    await globalThis.enviarPedidosASAPViaServiceLayer([
      { _fsId: 'p1', ...pedido({ lines: lineas }) },
    ]);
    expect(H.createCalls).toHaveLength(1);
    expect(H.createCalls[0].DocumentLines.map((d) => d.ItemCode)).toEqual([REAL, 'NORMAL1']);
    expect(H.confirmCalls.filter((m) => /STOCK CAMBIO/.test(m))).toEqual([]);
  });
  it('index.html guarda la foto de stock original y el bundle define la traducción', () => {
    const html = readFileSync('index.html', 'utf-8');
    expect(html).toContain('window._sapStockCodes = d.stock');
    expect(html).toContain('window._sapStockCodes = r.stockMap');
    expect(readFileSync('src/main.js', 'utf-8')).toContain('window.sapGetProductCode =');
    expect(readFileSync('app.bundle.js', 'utf-8')).toContain('window.sapGetProductCode=');
  });
});
