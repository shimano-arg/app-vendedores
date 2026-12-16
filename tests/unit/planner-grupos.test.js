import { describe, expect, it } from 'vitest';
import {
  afuera,
  alQuitar,
  candidatas,
  completar,
  etapa,
  miembros,
  tarjetas,
} from '../../src/domains/planner/grupos.js';

const p = (n, mas = {}) => ({
  id: `p${n}`,
  orderNumber: n,
  clientCardCode: 'C1',
  transferidoSAP: { orderDocEntry: n },
  ...mas,
});
const ids = (lista) => lista.map((x) => x.id);

describe('planner: órdenes de una misma factura', () => {
  const a = p(1, { plannerGrupo: 'g' });
  const b = p(2, { plannerGrupo: 'g' });
  const facturada = p(3, { plannerGrupo: 'g', lines: [{ qtyInvoiced: 1 }] });
  const suelta = p(4);
  const todos = [suelta, facturada, b, a];

  it('junta las de la columna y separa las que ya se movieron', () => {
    expect(ids(miembros(b, todos))).toEqual(['p1', 'p2']);
    expect(ids(miembros(suelta, todos))).toEqual(['p4']);
    expect(ids(afuera(a, todos))).toEqual(['p3']);
    expect(afuera(suelta, todos)).toEqual([]);
  });

  it('si un filtro deja pasar una, entran todas las de la factura', () => {
    expect(ids(completar([b], todos))).toEqual(['p1', 'p2']);
    expect(ids(tarjetas([suelta, b, a]))).toEqual(['p4', 'p1']);
  });

  it('la tarjeta está lista o enviada solo si lo están todas', () => {
    const listo = { plannerStage: 'listo_facturar' };
    const enviado = { plannerStage: 'enviado_facturar' };
    expect(etapa([listo, {}])).toBeNull();
    expect(etapa([listo, enviado])).toBe('listo_facturar');
    expect(etapa([enviado, enviado])).toBe('enviado_facturar');
  });

  it('ofrece solo tarjetas del mismo cliente, en la columna y sin enviar', () => {
    const lista = [
      a,
      b,
      suelta,
      p(5, { clientCardCode: 'C2' }),
      p(6, { plannerStage: 'enviado_facturar' }),
      p(7, { transferidoSAP: { docNum: 7 } }),
    ];
    expect(candidatas(suelta, lista).map(ids)).toEqual([['p1', 'p2']]);
    expect(candidatas(a, lista).map(ids)).toEqual([['p4']]);
    expect(candidatas(lista[4], lista)).toEqual([]);
    expect(candidatas(p(8, { clientCardCode: '' }), lista)).toEqual([]);
  });

  it('al quitar una, si queda otra sola también se libera', () => {
    expect(ids(alQuitar(a, [a, b, suelta]))).toEqual(['p1', 'p2']);
    expect(ids(alQuitar(a, todos))).toEqual(['p1']);
  });
});
