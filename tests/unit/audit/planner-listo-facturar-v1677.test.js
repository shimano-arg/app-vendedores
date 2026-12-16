// Planner: tilde "Listo para facturar" y observaciones a la vista.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { computeColumn } from '../../../src/domains/planner/compute-column.js';

const html = readFileSync(resolve(__dirname, '../../../index.html'), 'utf8');
const tramo = (a, b) => {
  const i = html.indexOf(a);
  return html.slice(i, html.indexOf(b, i));
};
const codigo =
  tramo('function _plannerVendedor(', 'function _plannerVendedorClave(') +
  tramo('function _plannerGuardarEtapa(', 'async function onPlannerColDrop(') +
  tramo('function renderPlannerCard(', 'async function togglePlannerWaitlistState(');

function armar(update = async () => {}, userRole = 'gerente') {
  const alert = vi.fn();
  const doc = vi.fn(() => ({ update }));
  const firestore = {
    FieldValue: { arrayUnion: (x) => [x], serverTimestamp: () => 'ahora' },
    Timestamp: { now: () => 'ahora' },
  };
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const fns = new Function(
    'fbDb',
    'firebase',
    'alert',
    'window',
    'userRole',
    'console',
    'escapeHtml',
    'escapeAttr',
    '_plannerFmtDate',
    '_plannerComputeTotal',
    '_plannerComputeInvoicedTotal',
    '_plannerComputePaidTotal',
    `${codigo}; return { renderPlannerCard, plannerMarcarFacturacion };`
  )(
    { collection: () => ({ doc }) },
    { auth: () => ({ currentUser: { uid: 'u1', email: 'u1@test' } }), firestore },
    alert,
    {},
    userRole,
    { error() {} },
    esc,
    esc,
    () => '1/1',
    () => 1,
    () => 1,
    () => 1
  );
  return { ...fns, alert, doc };
}

const casilla = (checked) => ({
  checked,
  disabled: false,
  closest: () => ({ dataset: { pedidoId: 'p1' } }),
});
const pedido = { id: 'p1', clientName: 'Cliente', ownerVendor: 'V', lines: [] };

describe('planner: listo para facturar', () => {
  it('el tilde aparece solo en Pendiente de facturar y pinta la tarjeta', () => {
    const { renderPlannerCard } = armar();
    const sin = renderPlannerCard(pedido, 'ordenes');
    expect(sin).toContain('type="checkbox"');
    expect(sin).not.toContain(' checked');
    expect(sin).not.toContain('state-listo-facturar');
    const listo = { ...pedido, plannerStage: 'listo_facturar' };
    const con = renderPlannerCard(listo, 'ordenes');
    expect(con).toContain(' checked');
    expect(con).toContain('state-listo-facturar');
    for (const c of ['lista_espera', 'oferta', 'facturar', 'cobrado']) {
      expect(renderPlannerCard(listo, c)).not.toMatch(/checkbox|state-listo-facturar/);
    }
  });

  it('la marca no mueve el pedido de columna', () => {
    const base = { plannerStage: 'listo_facturar', transferidoSAP: { orderDocEntry: 1 } };
    expect(computeColumn(base)).toBe('ordenes');
    expect(computeColumn({ ...base, lines: [{ qtyInvoiced: 1 }] })).toBe('facturar');
  });

  it('guarda y quita la marca, y deja quién lo hizo', async () => {
    const update = vi.fn(async () => {});
    const { plannerMarcarFacturacion, doc } = armar(update);
    await plannerMarcarFacturacion(casilla(true), 'listo_facturar');
    await plannerMarcarFacturacion(casilla(false), 'listo_facturar');
    expect(doc).toHaveBeenCalledWith('p1');
    expect(update.mock.calls.map(([d]) => d.plannerStage)).toEqual(['listo_facturar', null]);
    expect(update.mock.calls.map(([d]) => d.plannerHistory[0].stage)).toEqual([
      'listo_facturar',
      'no_facturar',
    ]);
    expect(update.mock.calls[0][0].plannerHistory[0].movedBy).toBe('u1');
  });

  it('enviado: lo marca quien factura, solo si está listo, y al quitarlo vuelve a listo', async () => {
    const tildes = (rol, plannerStage) =>
      armar(undefined, rol)
        .renderPlannerCard({ ...pedido, plannerStage }, 'ordenes')
        .match(/<input[^>]*>/g)
        .map((i) => `${/ checked/.test(i) ? 'si' : 'no'}${/ disabled/.test(i) ? ' fijo' : ''}`);
    expect(tildes('gerente', undefined)).toEqual(['no', 'no fijo']);
    expect(tildes('gerente', 'listo_facturar')).toEqual(['si', 'no']);
    expect(tildes('gerente', 'enviado_facturar')).toEqual(['si fijo', 'si']);
    expect(tildes('vendedor', 'listo_facturar')).toEqual(['si', 'no fijo']);
    expect(tildes('interno', 'enviado_facturar')).toEqual(['si fijo', 'si fijo']);

    const update = vi.fn(async () => {});
    const { plannerMarcarFacturacion, renderPlannerCard } = armar(update);
    await plannerMarcarFacturacion(casilla(true), 'enviado_facturar');
    await plannerMarcarFacturacion(casilla(false), 'enviado_facturar');
    expect(update.mock.calls.map(([d]) => [d.plannerStage, d.plannerHistory[0].stage])).toEqual([
      ['enviado_facturar', 'enviado_facturar'],
      ['listo_facturar', 'no_enviado'],
    ]);
    const enviado = { ...pedido, plannerStage: 'enviado_facturar' };
    expect(renderPlannerCard(enviado, 'ordenes')).toContain('state-enviado-facturar');
    expect(renderPlannerCard(enviado, 'facturar')).not.toContain('state-enviado-facturar');
  });

  it('si no se pudo guardar, el tilde vuelve atrás y avisa', async () => {
    const { plannerMarcarFacturacion, alert } = armar(async () => {
      throw { code: 'permission-denied' };
    });
    const c = casilla(true);
    await plannerMarcarFacturacion(c, 'listo_facturar');
    expect(c.checked).toBe(false);
    expect(c.disabled).toBe(false);
    expect(alert).toHaveBeenCalledTimes(1);
  });
});

describe('planner: observaciones', () => {
  it('se ven en todas las columnas, sin interpretar HTML', () => {
    const { renderPlannerCard } = armar();
    const p = { ...pedido, observaciones: ' No facturar <b>todavía</b> ' };
    for (const c of ['lista_espera', 'oferta', 'ordenes', 'facturar', 'cobrado']) {
      expect(renderPlannerCard(p, c)).toContain('No facturar &lt;b>todavía');
    }
    expect(renderPlannerCard({ ...pedido, observaciones: '  ' }, 'ordenes')).not.toContain(
      'planner-obs'
    );
  });
});
