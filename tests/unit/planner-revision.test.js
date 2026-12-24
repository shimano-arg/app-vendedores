import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', {});
const { filasRevision, filasSugeridas } = await import('../../src/domains/planner/revision.js');

const item = (pedidoId, motivo = 'sin_orden') => ({ pedidoId, sqDocNum: 5, motivo });

describe('ofertas para revisar', () => {
  it('muestra cliente, vendedor y motivo, agrupadas por vendedor', () => {
    const pedidos = {
      a: { clientName: 'Cliente A', ownerVendor: 'VENDEDOR Z', orderNumber: 10 },
      b: { clientName: 'Cliente B', vendorAssigned: 'VENDEDOR A', ownerVendor: 'VENDEDOR Z' },
    };
    const filas = filasRevision([item('a'), item('b', 'varias_ordenes')], (id) => pedidos[id]);
    expect(filas.map((f) => f.cliente)).toEqual(['Cliente B', 'Cliente A']);
    expect(filas[1].detalle).toBe('VENDEDOR Z · ORDEN 10 · Oferta SAP 5');
    expect(filas[0].motivo).toContain('más de una orden');
  });

  it('saca las que ya se destrabaron o cerraron y no pierde las viejas', () => {
    const pedidos = { a: { transferidoSAP: { orderDocEntry: 1 } }, b: { closedAt: '2026-12-15' } };
    const filas = filasRevision([item('a'), item('b'), item('vieja')], (id) => pedidos[id]);
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ id: 'vieja', abrible: false, detalle: 'Oferta SAP 5' });
  });

  it('muestra la posible orden con lo que coincide, solo si el pedido sigue esperando', () => {
    const pedidos = {
      a: { clientName: 'Cliente A', ownerVendor: 'VENDEDOR Z', orderNumber: 10 },
      b: { transferidoSAP: { orderDocEntry: 1 } },
      c: { closedAt: '2026-12-15' },
    };
    const sugerida = (pedidoId) => ({
      pedidoId,
      sqDocNum: 5,
      orderDocEntry: 11,
      orderDocNum: 20011,
      iguales: 12,
      enOrden: 12,
      enOferta: 14,
    });
    const filas = filasSugeridas(['a', 'b', 'c', 'sinCargar'].map(sugerida), (id) => pedidos[id]);
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({
      id: 'a',
      orderDocEntry: 11,
      detalle: 'VENDEDOR Z · ORDEN 10 · Oferta SAP 5',
      motivo: 'Posible orden: SAP 20011',
      parecido: 'Coinciden 12 unidades (14 en la oferta, 12 en la orden)',
    });
  });

  it('se carga al abrir Config', () => {
    const html = readFileSync('index.html', 'utf8');
    expect(html).toContain('id="planner-revision-root"');
    expect(html).toMatch(
      /key === 'config'\) \{ renderPlannerConfig\(\); window\.renderPlannerRevision/
    );
    expect(readFileSync('src/main.js', 'utf8')).toContain("'./domains/planner/revision.js'");
  });
});
