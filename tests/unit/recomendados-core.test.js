// @ts-check
import { describe, expect, it } from 'vitest';
import {
  agruparCompras,
  armarPedido,
  CONFIG_DEFECTO,
  calcularRecomendados,
  cicloEstimado,
  distanciaKm,
  elegirVecinos,
  estadoTemporada,
  normalizarConfig,
  puntajeRecompra,
  resolverCoordenadas,
  textoPeriodo,
} from '../../functions/core/recomendados-core.js';

const HOY = '2026-12-17';

/** Escenario inventado: 6 casas en la misma localidad. */
function escenario(/** @type {any} */ extra = {}) {
  const clientes = ['A', 'B', 'C', 'D', 'E', 'F'].map((cc) => ({
    cardCode: cc,
    nombre: `CASA ${cc}`,
    localidad: 'Pueblo Uno',
    provincia: 'BUENOS AIRES',
    vendedor: 'VENDEDOR UNO',
    lat: -34.7,
    lng: -58.2,
    precision: 'address',
  }));
  /** @type {any[]} */
  const ventas = [];
  let doc = 1;
  const compra = (cc, sku, fecha, uds, ars, tipo = 'INVOICE') =>
    ventas.push({ cc, sku, fecha, doc: doc++, uds, ars, tipo });
  // A compra REEL cada 30 días y dejó de hacerlo.
  compra('A', 'REEL', '2026-08-01', 10, 500000);
  compra('A', 'REEL', '2026-08-31', 10, 500000);
  compra('A', 'REEL', '2026-09-30', 10, 500000);
  // Los vecinos llevan CANA y LINEA; A no.
  for (const cc of ['B', 'C', 'D', 'E']) {
    compra(cc, 'CANA', '2026-11-10', 8, 400000);
    compra(cc, 'LINEA', '2026-11-10', 20, 300000);
  }
  const articulos = [
    { sku: 'REEL', desc: 'Reel Prueba 4000', precio: 50000, libre: 400 },
    { sku: 'CANA', desc: 'Caña Prueba', precio: 50000, libre: 400 },
    { sku: 'LINEA', desc: 'Línea Prueba', precio: 15000, libre: 400 },
    { sku: 'PEJE', desc: 'Caña Telescópica Pejerrey', precio: 60000, libre: 400 },
  ];
  return { hoy: HOY, clientes, ventas, articulos, pendientes: new Map(), centros: [], ...extra };
}

describe('agruparCompras', () => {
  it('junta facturas a 7 días o menos como una sola compra', () => {
    const r = agruparCompras([
      { fecha: '2026-12-14', uds: 3 },
      { fecha: '2026-12-16', uds: 2 },
      { fecha: '2026-11-01', uds: 10 },
    ]);
    expect(r).toEqual([
      { desde: '2026-11-01', hasta: '2026-11-01', uds: 10 },
      { desde: '2026-12-14', hasta: '2026-12-16', uds: 5 },
    ]);
  });
});

describe('ciclo y recompra', () => {
  it('con una compra usa la referencia', () => {
    expect(
      cicloEstimado([{ desde: '2026-10-01', hasta: '2026-10-01', uds: 1 }], CONFIG_DEFECTO)
    ).toBe(45);
  });
  it('mezcla el ciclo propio con la referencia', () => {
    const c = ['2026-08-01', '2026-08-31', '2026-09-30'].map((f) => ({
      desde: f,
      hasta: f,
      uds: 1,
    }));
    expect(cicloEstimado(c, CONFIG_DEFECTO)).toBe((30 * 2 + 45 * 2) / 4);
  });
  it('vale 0 antes del ciclo, 0,5 justo en el ciclo y nunca pasa de 1', () => {
    expect(puntajeRecompra(44, 45, 3, CONFIG_DEFECTO)).toBe(0);
    expect(puntajeRecompra(45, 45, 3, CONFIG_DEFECTO)).toBe(0.5);
    expect(puntajeRecompra(900, 45, 3, CONFIG_DEFECTO)).toBe(1);
    expect(puntajeRecompra(900, 45, 1, CONFIG_DEFECTO)).toBe(0.6);
  });
});

describe('temporada', () => {
  it('en temporada, fuera de temporada y sin calendario', () => {
    expect(estadoTemporada('Caña Pejerrey', 7, CONFIG_DEFECTO)).toMatchObject({ estado: 'si' });
    expect(estadoTemporada('Caña Pejerrey', 12, CONFIG_DEFECTO)).toMatchObject({ estado: 'no' });
    expect(estadoTemporada('Reel 4000', 12, CONFIG_DEFECTO)).toMatchObject({ estado: 'neutro' });
  });
});

describe('ubicación y vecinos', () => {
  it('mide distancias', () => {
    expect(distanciaKm({ lat: -34.7, lng: -58.2 }, { lat: -34.7, lng: -58.2 })).toBe(0);
    expect(distanciaKm({ lat: -34.6, lng: -58.4 }, { lat: -31.4, lng: -64.2 })).toBeGreaterThan(
      600
    );
  });
  it('si la coordenada está a más de 60 km de su localidad usa el centro', () => {
    const centros = [{ localidad: 'Playa Sur', provincia: 'BUENOS AIRES', lat: -38.8, lng: -60.1 }];
    const base = {
      cardCode: 'X',
      localidad: 'PLAYA SUR',
      provincia: 'Buenos Aires',
      precision: 'address',
    };
    expect(resolverCoordenadas([{ ...base, lat: -34.6, lng: -58.4 }], centros).get('X')).toEqual({
      lat: -38.8,
      lng: -60.1,
    });
    expect(resolverCoordenadas([{ ...base, lat: -38.81, lng: -60.11 }], centros).get('X')).toEqual({
      lat: -38.81,
      lng: -60.11,
    });
  });
  it('una coordenada provincial no sirve', () => {
    const c = {
      cardCode: 'X',
      localidad: 'NADA',
      provincia: 'CHACO',
      lat: -27,
      lng: -59,
      precision: 'province',
    };
    expect(resolverCoordenadas([c], []).get('X')).toBeNull();
  });
  it('amplía la distancia solo hasta juntar 5 casas', () => {
    const mk = (cc, loc, lat) => ({
      cardCode: cc,
      localidad: loc,
      provincia: 'P',
      pos: { lat, lng: -58 },
    });
    const yo = mk('YO', 'Uno', -34);
    const cerca = [1, 2, 3, 4].map((i) => mk('C' + i, 'Dos', -34.05));
    const lejos = mk('L', 'Tres', -34.7); // ~78 km
    const r = elegirVecinos(yo, [yo, ...cerca, lejos], CONFIG_DEFECTO);
    expect(r.radioKm).toBe(100);
    expect(r.vecinos).toHaveLength(5);
    expect(r.vecinos).not.toContain('YO');
  });
});

describe('armarPedido', () => {
  const l = (sku, importe, puntaje) => ({ sku, importe, puntaje });
  it('pasado el mínimo saltea lo que excede el tope y sigue', () => {
    const r = armarPedido(
      [l('A', 600000, 90), l('B', 500000, 80), l('C', 900000, 70), l('D', 300000, 60)],
      1500000,
      CONFIG_DEFECTO
    );
    expect(r.lineas.map((x) => x.sku)).toEqual(['A', 'B', 'D']);
    expect(r.total).toBe(1400000);
    expect(r.suplentes.map((x) => x.sku)).toEqual(['C']);
  });
});

describe('armarPedido con pocos artículos', () => {
  it('completa con los suplentes más baratos', () => {
    const r = armarPedido(
      [
        { sku: 'A', importe: 1200000 },
        { sku: 'B', importe: 400000 },
        { sku: 'C', importe: 100000 },
        { sku: 'D', importe: 200000 },
      ],
      1200000,
      CONFIG_DEFECTO
    );
    expect(r.lineas.map((x) => x.sku)).toEqual(['A', 'C', 'D']);
    expect(r.total).toBe(1500000);
    expect(r.suplentes.map((x) => x.sku)).toEqual(['B']);
  });
});

describe('calcularRecomendados', () => {
  const cfg = normalizarConfig({ minimoArs: 500000 });
  const de = (/** @type {any} */ r, /** @type {string} */ cc) =>
    r.pedidos.find((p) => p.cardCode === cc);

  it('arma el pedido con recompra y vecinos, y cierra el total', () => {
    const p = de(calcularRecomendados(escenario(), cfg), 'A');
    expect(p.lineas.map((x) => x.sku).sort()).toEqual(['CANA', 'LINEA', 'REEL']);
    expect(p.total).toBe(p.lineas.reduce((a, x) => a + x.cantidad * x.precio, 0));
    const reel = p.lineas.find((x) => x.sku === 'REEL');
    expect(reel.cantidad).toBe(10);
    expect(reel.motivo).toBe('Lo compra cada 4 semanas y hace 3 meses que no lleva');
    expect(p.lineas.find((x) => x.sku === 'CANA').motivo).toBe('Lo llevan 4 casas de Pueblo Uno');
  });
  it('no ofrece lo pendiente, lo que no tiene stock ni lo fuera de temporada', () => {
    const e = escenario({ pendientes: new Map([['A', new Set(['REEL'])]]) });
    e.articulos[1].libre = 0;
    for (const cc of ['B', 'C', 'D'])
      e.ventas.push({
        cc,
        sku: 'PEJE',
        fecha: '2026-11-10',
        doc: 99,
        uds: 5,
        ars: 300000,
        tipo: 'INVOICE',
      });
    const r = calcularRecomendados(e, normalizarConfig({ minimoArs: 1, minimoArticulos: 1 }));
    expect(de(r, 'A').lineas.map((x) => x.sku)).toEqual(['LINEA']);
  });
  it('tope del 25% del stock libre', () => {
    const e = escenario();
    e.articulos[0].libre = 12;
    expect(
      de(calcularRecomendados(e, normalizarConfig({ minimoArs: 1 })), 'A').lineas.find(
        (x) => x.sku === 'REEL'
      ).cantidad
    ).toBe(3);
  });
  it('si no llega al mínimo no hay pedido', () => {
    expect(
      de(calcularRecomendados(escenario(), normalizarConfig({ minimoArs: 50000000 })), 'A')
    ).toBeUndefined();
  });
  it('una compra devuelta entera no cuenta como compra', () => {
    const e = escenario();
    e.ventas.push({
      cc: 'A',
      sku: 'REEL',
      fecha: '2026-10-01',
      doc: 500,
      uds: -30,
      ars: -1500000,
      tipo: 'CREDIT_NOTE',
    });
    const p = de(
      calcularRecomendados(e, normalizarConfig({ minimoArs: 1, minimoArticulos: 1 })),
      'A'
    );
    expect(p.lineas.map((x) => x.sku)).not.toContain('REEL');
  });
  it('un cliente sin compras recibe pedido por vecinos y queda marcado', () => {
    // F solo tiene 2 artículos posibles: los que llevan sus vecinos.
    const c2 = normalizarConfig({ minimoArs: 500000, minimoArticulos: 2 });
    expect(de(calcularRecomendados(escenario(), c2), 'F')).toMatchObject({ clienteNuevo: true });
  });
  it('ordena de mayor a menor y repite el mismo resultado con las filas en otro orden', () => {
    const a = calcularRecomendados(escenario(), cfg);
    const e = escenario();
    e.ventas.reverse();
    e.clientes.reverse();
    e.articulos.reverse();
    expect(calcularRecomendados(e, cfg)).toEqual(a);
    const t = a.pedidos.map((p) => p.total);
    expect(t).toEqual([...t].sort((x, y) => y - x));
  });
  it('los motivos no nombran a otros clientes ni usan jerga', () => {
    const m = calcularRecomendados(escenario(), cfg)
      .pedidos.flatMap((p) => p.lineas.map((x) => x.motivo))
      .join(' ');
    expect(m).not.toMatch(/CASA [A-F]|SKU|score|backorder/i);
  });
});

describe('configuración y textos', () => {
  it('una configuración rota vuelve a los valores por defecto', () => {
    expect(normalizarConfig({ pesos: { recompra: 'x' }, minimoArs: -5 })).toEqual(CONFIG_DEFECTO);
    expect(normalizarConfig(null)).toEqual(CONFIG_DEFECTO);
  });
  it('períodos en castellano llano', () => {
    expect(textoPeriodo(5)).toBe('5 días');
    expect(textoPeriodo(21)).toBe('3 semanas');
    expect(textoPeriodo(62)).toBe('2 meses');
  });
});
