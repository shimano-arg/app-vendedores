// Planner: el interno filtra sus clientes, con o sin los de sus parejas.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const html = readFileSync(resolve(__dirname, '../../../index.html'), 'utf8');
const tramo = (a, b) => {
  const i = html.indexOf(a);
  return html.slice(i, html.indexOf(b, i));
};
const codigo =
  tramo('const LEGACY_VENDOR_ALIAS', 'window._canonVendor') +
  tramo('var plannerClientFilter', 'function _plannerPedidoInMonth(') +
  tramo('function getMyAllowedVendorKeys(', 'function vendorAllowed(') +
  tramo('const VENDOR_INCLUDES_OTHERS', '// =====');

function visibles(filtro, { rol = 'interno', yo = 'SANTIAGO ESTEBAN', vendedor = '' } = {}) {
  return new Function(
    'userRole',
    'assignedVendor',
    'document',
    `const myExternalPartners = [], plannerPedidosCache = new Map(), plannerWaitlistCache = new Map();
    const renderPlannerKanban = () => {};
    ${codigo}
    setPlannerParejasFilter('${filtro}');
    setPlannerVendorFilter('${vendedor}');
    return ['SANTIAGO ESTEBAN', 'MAURICIO GIL', 'PACHI', 'MARTIN BOIERO', 'IOANNIS PALKOUDAKIS',
      'GONZALO DE LA ROSA', 'FEDERICO CASTELANELLI', '']
      .filter((v) => _plannerMatchesFilters({ vendorAssigned: v }));`
  )(rol, yo, { getElementById: () => null });
}

describe('planner: filtro Parejas', () => {
  it('Sí: sus clientes y los de sus parejas', () => {
    expect(visibles('si')).toEqual(['SANTIAGO ESTEBAN', 'MAURICIO GIL', 'PACHI', 'MARTIN BOIERO']);
    expect(visibles('si', { yo: 'IOANNIS PALKOUDAKIS' })).toEqual([
      'IOANNIS PALKOUDAKIS',
      'GONZALO DE LA ROSA',
      'FEDERICO CASTELANELLI',
    ]);
  });

  it('No: solo sus clientes; sin elegir, todos', () => {
    expect(visibles('no')).toEqual(['SANTIAGO ESTEBAN']);
    expect(visibles('')).toHaveLength(8);
  });

  it('se combina con el filtro de vendedor y no afecta a otros roles', () => {
    expect(visibles('si', { vendedor: 'PACHI' })).toEqual(['PACHI', 'MARTIN BOIERO']);
    expect(visibles('no', { rol: 'admin' })).toHaveLength(8);
  });
});
