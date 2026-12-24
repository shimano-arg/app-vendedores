import { describe, expect, it } from 'vitest';
import { medirRecomendados } from '../../functions/core/recomendados-medicion-core.js';

const f = (fecha, uds, precio = 1000) => ({ fecha, uds, ars: uds * precio });
const cliente = (cardCode, skus) => ({
  cardCode,
  skus: Object.entries(skus).map(([sku, facturas]) => ({ sku, facturas })),
});
const envio = (cardCode, fecha, lineas) => ({
  recId: `${cardCode}-${fecha}`,
  cardCode,
  fecha,
  lineas: Object.entries(lineas).map(([sku, cantidad]) => ({
    sku,
    cantidad,
    importe: cantidad * 1000,
  })),
});
const medir = (envios, clientes, confirmados = envios.map((e) => e.recId)) =>
  medirRecomendados({ envios, clientes, mes: '2026-12', confirmados: new Set(confirmados) });

describe('medirRecomendados', () => {
  it('cuenta hasta lo enviado, del mismo cliente y artículo', () => {
    const r = medir(
      [envio('C1', '2026-12-10', { A: 5, B: 2 })],
      [
        cliente('C1', { A: [f('2026-12-12', 8)], Z: [f('2026-12-12', 9)] }),
        cliente('C2', { B: [f('2026-12-12', 2)] }),
      ]
    );
    expect(r).toEqual({ enviados: 1, montoEnviado: 7000, pedidosFacturados: 1, facturado: 5000 });
  });

  it('no cuenta lo facturado antes de enviar ni después de 30 días', () => {
    const c = [cliente('C1', { A: [f('2026-11-09', 1), f('2026-12-11', 1)] })];
    expect(medir([envio('C1', '2026-11-10', { A: 5 })], c).facturado).toBe(0);
    expect(medir([envio('C1', '2026-11-11', { A: 5 })], c).facturado).toBe(1000);
  });

  it('la misma factura no se cuenta en dos envíos', () => {
    const envios = [envio('C1', '2026-12-05', { A: 4 }), envio('C1', '2026-12-01', { A: 4 })];
    const r = medir(envios, [cliente('C1', { A: [f('2026-12-06', 5)] })]);
    expect(r.facturado).toBe(5000);
    expect(r.pedidosFacturados).toBe(2);
  });

  it('un envío que no se confirmó no suma ni le saca la factura a otro', () => {
    const borrado = envio('C1', '2026-12-01', { A: 4 });
    const bueno = envio('C1', '2026-12-05', { A: 4 });
    const c = [cliente('C1', { A: [f('2026-12-06', 4)] })];
    expect(medir([borrado], c, [])).toEqual({
      enviados: 1,
      montoEnviado: 4000,
      pedidosFacturados: 0,
      facturado: 0,
    });
    expect(medir([borrado, bueno], c, [bueno.recId])).toMatchObject({
      pedidosFacturados: 1,
      facturado: 4000,
    });
  });

  it('las notas de crédito restan', () => {
    const r = medir(
      [envio('C1', '2026-12-01', { A: 5 })],
      [cliente('C1', { A: [f('2026-12-02', 5), f('2026-12-09', -2)] })]
    );
    expect(r.facturado).toBe(3000);
  });

  it('lo facturado el mes pasado consume lo enviado y no suma a este mes', () => {
    const r = medir(
      [envio('C1', '2026-11-25', { A: 5 })],
      [cliente('C1', { A: [f('2026-12-03', 4)] }), cliente('C1', { A: [f('2026-11-28', 3)] })]
    );
    expect(r).toEqual({ enviados: 0, montoEnviado: 0, pedidosFacturados: 1, facturado: 2000 });
  });
});
