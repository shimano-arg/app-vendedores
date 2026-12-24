// v1603: Reparto no debe presentar el snapshot histórico como demanda actual.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const html = readFileSync(resolve(__dirname, '../../../index.html'), 'utf8');

describe('reparto: demanda actual vs snapshot de ingreso', () => {
  it('usa pedidos actuales cuando el snapshot de pedidos terminó de cargar', () => {
    const i = html.indexOf('function _repartoClientesActuales(ing){');
    expect(i).toBeGreaterThan(0);
    const section = html.slice(i, i + 900);

    expect(section).toContain('window._pedidosSnapshotLoaded === true');
    expect(section).toContain('_repartoLiveClientesBO(ing && ing.sku)');
    expect(section).toContain("fuente: 'actual'");
  });

  it('solo usa el snapshot como fallback mientras falta la demanda actual', () => {
    const i = html.indexOf('function _repartoClientesActuales(ing){');
    const section = html.slice(i, i + 1_200);

    expect(section).toContain('_repartoFiltrarClientesVivos(_snap)');
    expect(section).toContain("fuente: 'snapshot'");
  });

  it('el resumen y la tarjeta etiquetan la fuente visible', () => {
    const renderStart = html.indexOf('function _repartoRender(){');
    const renderEnd = html.indexOf('// v1309', renderStart);
    const render = html.slice(renderStart, renderEnd);
    const cardStart = html.indexOf('function _repartoBuildCard(ing');
    const card = html.slice(cardStart, cardStart + 12_000);

    expect(render).toContain('_repartoClientesActuales(i)');
    expect(render).toContain('clientes activos');
    expect(card).toContain('Demanda activa: ');
    expect(card).toContain('Demanda (snapshot): ');
    expect(card).toContain('Sin clientes activos');
  });

  it('no descarta ingresos solo porque el snapshot histórico quedó vacío', () => {
    const render = html.slice(
      html.indexOf('function _repartoCardsVigentes(){'),
      html.indexOf('function _repartoRender(){')
    );

    expect(render).toContain('const _withDemand = (_repartoIngresos || []).filter');
    expect(render).toContain('_repartoClientesActuales(i).clientes.length > 0');
  });

  it('v1657: solo muestra SKU con stock en dep 11 o en tránsito', () => {
    const render = html.slice(
      html.indexOf('function _repartoCardsVigentes(){'),
      html.indexOf('function _repartoRender(){')
    );

    expect(render).toContain('return _withStock.filter((i) => _repartoStockFisico(i) > 0);');
    expect(html).toContain('const _withStock = _repartoCardsVigentes();');
    expect(html).not.toContain('id="reparto-hide-nostock"');
  });

  it('refresca Reparto cuando llega el snapshot actual de pedidos', () => {
    const i = html.indexOf("const rm = document.getElementById('reparto-modal');");
    expect(i).toBeGreaterThan(0);
    const section = html.slice(i, i + 500);

    expect(section).toContain("rm.classList.contains('open')");
    expect(section).toContain("typeof _repartoRender === 'function'");
    expect(section).toContain('_repartoRender();');
  });

  it('usa el bucket correcto para ingresos de dep 11 y tránsito dep 12', () => {
    const helperStart = html.indexOf('function _repartoEsTransito(ing){');
    const helper = html.slice(helperStart, helperStart + 1_200);
    const cardStart = html.indexOf('function _repartoBuildCard(ing');
    const card = html.slice(cardStart, cardStart + 16_000);
    const breakdownStart = html.indexOf('window.getStockBreakdown = function(sku, opts){');
    const breakdown = html.slice(breakdownStart, breakdownStart + 5_500);

    expect(helper).toContain('Number(ing.warehouse) === 12');
    expect(helper).toContain("String(ing.source || '') === 'dep12'");
    expect(helper).toContain('getStockTransito(ing.sku)');
    expect(card).toContain("'Tránsito dep 12: '");
    expect(card).toContain("'Tránsito disponible'");
    expect(card).toContain('_bkNow.libreTransito');
    expect(breakdown).toContain('getStockTransito:');
  });
});
