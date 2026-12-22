// Pedidos del mes — vista Matriz: clientes x últimos 12 meses.
import { describe, expect, it, vi } from 'vitest';
import {
  agruparMatriz,
  buildMatrizQuery,
  MESES_MATRIZ,
  mesesHasta,
  pedidosDelMesCore,
} from '../../functions/core/pedidos-del-mes-core.js';

// 2026-03-10 11:00 ART.
const NOW = Date.parse('2026-03-10T14:00:00Z');

function fila(o) {
  return {
    card_code: 'C1',
    card_name: 'CLIENTE UNO',
    vendedor: 'VEND A',
    provincia: 'PROV',
    localidad: 'LOC',
    anio: 2026,
    mes: 1,
    ars: 1000,
    ...o,
  };
}

function mkDeps(rows, role) {
  return {
    runQuery: vi.fn(async () => rows),
    getUserRole: vi.fn(async () => role),
    cache: new Map(),
    now: () => NOW,
  };
}

describe('meses de la matriz', () => {
  it('12 meses terminando en el actual, del más viejo al más nuevo, cruzando el año', () => {
    const m = mesesHasta({ anio: 2026, mes: 3 });
    expect(MESES_MATRIZ).toBe(12);
    expect(m).toHaveLength(12);
    expect(m[0]).toEqual({ anio: 2025, mes: 4 });
    expect(m[9]).toEqual({ anio: 2026, mes: 1 });
    expect(m[11]).toEqual({ anio: 2026, mes: 3 });
  });
});

describe('query de la matriz', () => {
  it('rango y vendedores como parámetros, agrupado por cliente y mes contable', () => {
    const q = buildMatrizQuery(mesesHasta({ anio: 2026, mes: 3 }), {
      nacional: false,
      vendedor: 'VEND A',
    });
    expect(q.params).toEqual({
      desde: 2025 * 12 + 4,
      hasta: 2026 * 12 + 3,
      vendedores: ['VEND A'],
    });
    expect(q.query).not.toContain('VEND A');
    expect(q.query).toContain('is_pesca = TRUE');
    expect(q.query).toMatch(/GROUP BY v\.card_code, v\.anio_contable, v\.mes_contable/);
  });
  it('nacional: lista de vendedores vacía; no nacional sin vendedores: rechazado', () => {
    const m = mesesHasta({ anio: 2026, mes: 3 });
    expect(buildMatrizQuery(m, { nacional: true, vendedor: null }).params.vendedores).toEqual([]);
    expect(() =>
      buildMatrizQuery(m, { nacional: false, vendedor: null, vendedores: [] })
    ).toThrow();
  });
});

describe('agrupación de la matriz', () => {
  const meses = mesesHasta({ anio: 2026, mes: 3 });
  it('un valor por mes; meses sin compra en 0; orden por total', () => {
    const r = agruparMatriz(
      [
        fila({ mes: 1, ars: 1000 }),
        fila({ mes: 3, ars: 500 }),
        fila({ card_code: 'C2', card_name: 'CLIENTE DOS', anio: 2025, mes: 4, ars: 5000 }),
      ],
      meses
    );
    expect(r.clientes.map((c) => c.cardCode)).toEqual(['C2', 'C1']);
    const c1 = r.clientes[1];
    expect(c1.porMes).toHaveLength(12);
    expect(c1.porMes[9]).toBe(1000);
    expect(c1.porMes[11]).toBe(500);
    expect(c1.porMes[10]).toBe(0);
    expect(c1.totalArs).toBe(1500);
    expect(c1.mesesConCompra).toBe(2);
    expect(r.clientes[0].porMes[0]).toBe(5000);
    expect(r.totalesMes[9]).toBe(1000);
    expect(r.kpis).toEqual({ clientes: 2, ars: 6500 });
  });
  it('mes neto negativo (nota de crédito) se conserva y no cuenta como compra; filas fuera de rango se ignoran', () => {
    const r = agruparMatriz(
      [
        fila({ mes: 2, ars: -300 }),
        fila({ mes: 1, ars: 800 }),
        fila({ anio: 2024, mes: 1, ars: 9 }),
      ],
      meses
    );
    expect(r.clientes[0].porMes[10]).toBe(-300);
    expect(r.clientes[0].mesesConCompra).toBe(1);
    expect(r.clientes[0].totalArs).toBe(500);
  });
});

describe('pedidosDelMesCore vista matriz', () => {
  it('vendedor: alcance forzado por el servidor y respuesta con meses', async () => {
    const deps = mkDeps([fila({})], { role: 'vendedor', vendor: 'vend a' });
    const r = await pedidosDelMesCore(deps, {
      auth: { uid: 'u1' },
      data: { vista: 'matriz', vendedor: 'OTRO' },
    });
    expect(deps.runQuery.mock.calls[0][0].params.vendedores).toEqual(['VEND A']);
    expect(r.vista).toBe('matriz');
    expect(r.meses).toHaveLength(12);
    expect(r.meses[11]).toEqual({ anio: 2026, mes: 3 });
    expect(r.clientes[0].porMes[9]).toBe(1000);
  });
  it('caché separada de la vista de un mes', async () => {
    const deps = mkDeps([], { role: 'admin' });
    await pedidosDelMesCore(deps, { auth: { uid: 'u1' }, data: { vista: 'matriz' } });
    await pedidosDelMesCore(deps, { auth: { uid: 'u1' }, data: { vista: 'matriz' } });
    await pedidosDelMesCore(deps, { auth: { uid: 'u1' }, data: {} });
    expect(deps.runQuery).toHaveBeenCalledTimes(2);
  });
  it('vista desconocida: invalid-argument', async () => {
    const deps = mkDeps([], { role: 'admin' });
    await expect(
      pedidosDelMesCore(deps, { auth: { uid: 'u1' }, data: { vista: 'otra' } })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });
});

describe('velocidad: localidad desde la copia por hora de las fichas', () => {
  it('la consulta de un mes lee client_applications_vigente, no la vista pesada', async () => {
    const { buildPedidosDelMesQuery } = await import(
      '../../functions/core/pedidos-del-mes-core.js'
    );
    const q = buildPedidosDelMesQuery({ anio: 2026, mes: 3 }, { nacional: true, vendedor: null });
    expect(q.query).toContain('client_applications_vigente');
    expect(q.query).not.toContain('client_applications_raw_raw_latest');
  });
});
