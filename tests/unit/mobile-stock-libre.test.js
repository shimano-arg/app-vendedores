// Celular: el botón "Stock" muestra solo "Libre para la venta" y el número.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const HTML = readFileSync('index.html', 'utf8').replace(/\r\n/g, '\n');
const desde = HTML.indexOf('window.queryStockLive = function');
const fuente = HTML.slice(desde, HTML.indexOf('window.openStockModal = function', desde));

function consultar({ movil = true, hay = true, fisico = 20, libre = 7, pre = false } = {}) {
  const alert = vi.fn();
  const mvStockLibre = vi.fn(() => movil);
  const window = { mvStockLibre, getStockRealmenteDisponible: () => libre };
  new Function(
    'window',
    'alert',
    'STOCK_MAP',
    'STOCK_QUANTITIES',
    'STOCK_UPDATED_AT',
    'STOCK_WAREHOUSE_BREAKDOWN',
    'isPreLanzamiento',
    'getStockDisponibleVenta',
    fuente
  )(
    window,
    alert,
    { SKU1: hay },
    { SKU1: fisico },
    null,
    {},
    () => pre,
    () => fisico
  );
  window.queryStockLive('sku1');
  return { alert, mvStockLibre };
}

describe('consultar stock en el celular', () => {
  it('muestra el libre descontando reservas, sin el cartel', () => {
    const { alert, mvStockLibre } = consultar();
    expect(mvStockLibre).toHaveBeenCalledWith(7);
    expect(alert).not.toHaveBeenCalled();
  });

  it('sin stock o en pre-lanzamiento muestra 0', () => {
    expect(consultar({ hay: false }).mvStockLibre).toHaveBeenCalledWith(0);
    expect(consultar({ pre: true }).mvStockLibre).toHaveBeenCalledWith(0);
  });

  it('sin cantidad por depósito no inventa un 0', () => {
    const { alert, mvStockLibre } = consultar({ fisico: null });
    expect(mvStockLibre).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledOnce();
  });

  it('en computadora sigue el cartel completo', () => {
    expect(consultar({ movil: false }).alert).toHaveBeenCalledOnce();
  });
});
