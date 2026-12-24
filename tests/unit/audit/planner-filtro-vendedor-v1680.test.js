// Planner: filtro por vendedor del cliente.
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
  tramo('var plannerClientFilter', 'function _plannerPedidoInMonth(');

function armar(userRole = 'admin') {
  const sel = { dataset: {}, value: '', opciones: [], armados: 0 };
  sel.replaceChildren = (...o) => {
    sel.opciones = o.map((x) => x.value);
    sel.armados++;
  };
  const label = { style: {} };
  const document = {
    getElementById: (id) => (id === 'planner-vendor-filter' ? sel : label),
  };
  function Option(_texto, value) {
    this.value = value;
  }
  return new Function(
    'userRole',
    'document',
    'Option',
    'sel',
    'label',
    `var plannerPedidosCache = new Map([
      ['a', { clientName: 'Uno', vendorAssigned: 'GONZALO', ownerVendor: 'PABLO' }],
      ['b', { clientName: 'Dos', vendorAssigned: 'MARTIN BOIERO' }],
      ['c', { clientName: 'Tres' }]]);
    var plannerWaitlistCache = new Map([['d', { clientName: 'Cuatro', ownerVendor: 'gonzalo' }]]);
    ${codigo}
    function renderPlannerKanban() { renderPlannerVendorFilterOptions(); }
    const visibles = () => [...plannerPedidosCache.values(), ...plannerWaitlistCache.values()]
      .filter(_plannerMatchesFilters).map((p) => p.clientName);
    return { renderPlannerKanban, setPlannerVendorFilter, setPlannerClientFilter, visibles, sel, label,
      pedidos: plannerPedidosCache };`
  )(userRole, document, Option, sel, label);
}

describe('planner: filtro por vendedor', () => {
  it('muestra solo los clientes del vendedor, aunque el pedido lo haya cargado otro', () => {
    const p = armar();
    p.setPlannerVendorFilter('GONZALO');
    expect(p.visibles()).toEqual(['Uno', 'Cuatro']);
    p.setPlannerVendorFilter('PACHI');
    expect(p.visibles()).toEqual(['Dos']);
    p.setPlannerVendorFilter('(sin vendedor)');
    expect(p.visibles()).toEqual(['Tres']);
    p.setPlannerVendorFilter('');
    expect(p.visibles()).toHaveLength(4);
  });

  it('lista cada vendedor una vez y conserva el elegido aunque se quede sin pedidos', () => {
    const p = armar();
    p.renderPlannerKanban();
    p.renderPlannerKanban();
    expect(p.sel.armados).toBe(1); // no se rearma si no cambió
    expect(p.sel.opciones).toEqual(['', '(sin vendedor)', 'GONZALO', 'PACHI']);
    p.setPlannerVendorFilter('PACHI');
    p.pedidos.delete('b');
    p.renderPlannerKanban();
    expect(p.sel.opciones).toContain('PACHI');
    expect(p.visibles()).toEqual([]);
  });

  it('el vendedor no ve el filtro', () => {
    const p = armar('vendedor');
    p.renderPlannerKanban();
    expect(p.label.style.display).toBe('none');
  });
});
