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
    const cardStart = html.indexOf('function _repartoBuildCard(ing){');
    const card = html.slice(cardStart, cardStart + 12_000);

    expect(render).toContain('_repartoClientesActuales(i)');
    expect(render).toContain('clientes activos');
    expect(card).toContain('Demanda activa: ');
    expect(card).toContain('Demanda (snapshot): ');
    expect(card).toContain('Sin clientes activos');
  });

  it('no descarta ingresos solo porque el snapshot histórico quedó vacío', () => {
    const renderStart = html.indexOf('function _repartoRender(){');
    const renderEnd = html.indexOf('// v1309', renderStart);
    const render = html.slice(renderStart, renderEnd);

    expect(render).toContain('const _withDemand = (_repartoIngresos || []).filter');
    expect(render).toContain('_source.clientes.length > 0');
    expect(render).toContain('Array.isArray(i.clientesBO) && i.clientesBO.length > 0');
  });

  it('refresca Reparto cuando llega el snapshot actual de pedidos', () => {
    const i = html.indexOf("const rm = document.getElementById('reparto-modal');");
    expect(i).toBeGreaterThan(0);
    const section = html.slice(i, i + 500);

    expect(section).toContain("rm.classList.contains('open')");
    expect(section).toContain("typeof _repartoRender === 'function'");
    expect(section).toContain('_repartoRender();');
  });
});
