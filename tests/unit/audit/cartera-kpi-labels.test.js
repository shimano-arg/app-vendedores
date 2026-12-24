import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, '../../../src/domains/cartera-vendor.js'), 'utf8');

describe('cartera vendor: labels de KPI', () => {
  it('mantiene los seis nombres comerciales solicitados', () => {
    const labels = [
      'TOTAL CARTERA',
      'BASE ACTIVA',
      'SIN COMPRA HACE 30 DIAS',
      'SIN COMPRA HACE 90 DIAS',
      'NUNCA VISITO/CONTACTO',
      'NUNCA COMPRO',
    ];

    for (const label of labels) expect(source).toContain(`label: '${label}'`);
  });

  it('no cambia los identificadores internos de los filtros', () => {
    expect(source).toContain("{ chip: 'todos', label: 'TOTAL CARTERA'");
    expect(source).toContain("{ chip: 'baseActiva90d', label: 'BASE ACTIVA'");
    expect(source).toContain("{ chip: 'dormidosVisita30d', label: 'SIN COMPRA HACE 30 DIAS'");
    expect(source).toContain("{ chip: 'dormidosCompra90d', label: 'SIN COMPRA HACE 90 DIAS'");
    expect(source).toContain("{ chip: 'nuncaVisitados', label: 'NUNCA VISITO/CONTACTO'");
    expect(source).toContain("{ chip: 'nuncaCompraron', label: 'NUNCA COMPRO'");
  });
});
