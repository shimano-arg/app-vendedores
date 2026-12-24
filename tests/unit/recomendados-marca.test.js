// Marca "Recomendado": el servidor la junta y la app la muestra.
import { expect, it } from 'vitest';
import { unirRecomendados } from '../../functions/core/recomendados-marca.js';
import { skusRecomendados } from '../../src/pure/recomendados-marca.js';

it('solo marca los artículos que siguen en la orden o el pedido', () => {
  const recomendados = [
    { recId: 'r1', sku: 'a' },
    { recId: 'r1', sku: 'B' },
  ];
  expect([...skusRecomendados({ recomendados, items: [{ code: 'A' }, { code: 'C' }] })]).toEqual([
    'A',
  ]);
  expect([...skusRecomendados({ recomendados, lines: [{ code: 'b' }] })]).toEqual(['B']);
  expect(skusRecomendados({ recomendados, items: [{ code: 'C' }] }).size).toBe(0);
  expect(skusRecomendados({ items: [{ code: 'A' }] }).size).toBe(0);
  expect(skusRecomendados(null).size).toBe(0);
});

it('al unir no repite, y sin marcas no agrega el campo', () => {
  const m = (recId, sku) => ({ recId, sku, qty: 1, at: 'x' });
  const r = unirRecomendados([
    { recomendados: [m('1', 'A')] },
    {},
    null,
    { recomendados: [m('1', 'a'), m('2', 'A')] },
  ]);
  expect(r.recomendados.map((x) => `${x.recId}${x.sku}`)).toEqual(['1A', '2A']);
  expect(unirRecomendados([{}, undefined])).toEqual({});
});
