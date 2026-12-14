// Planner: la oferta cerrada sin factura se marca en violeta.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const html = readFileSync(resolve(__dirname, '../../../index.html'), 'utf8');
const desde = html.indexOf('function _plannerOfertaSinFactura(');
const hasta = html.indexOf('async function togglePlannerWaitlistState(', desde);
const clase = new Function(`${html.slice(desde, hasta)}; return computePlannerCardStateClass;`)();

describe('planner: oferta sin factura', () => {
  it('marca solo la oferta cerrada', () => {
    expect(clase({ closedAt: '2026-12-02' }, 'oferta')).toBe('state-sin-factura');
    expect(clase({ closedAt: null }, 'oferta')).toBe('');
  });

  it('no cambia el color de las demás columnas', () => {
    expect(clase({ closedAt: '2026-12-02' }, 'facturar')).toBe('state-fact-pendiente');
    expect(clase({ closedAt: '2026-12-02' }, 'cobrado')).toBe('state-cobrado-full');
    expect(clase({ closedAt: '2026-12-02' }, 'ordenes')).toBe('');
  });
});
