import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { puedeVerRecomendados } from '../../functions/core/recomendados-acceso.js';
import {
  consultarRecomendados,
  ponerAlDia,
} from '../../functions/core/recomendados-consulta-core.js';

const AHORA = Date.parse('2026-12-15T15:00:00Z');
const linea = (sku, cantidad = 4, precio = 100000) => ({
  sku,
  desc: `REEL ${sku}`,
  cantidad,
  precio,
  importe: cantidad * precio,
  motivo: 'Lo llevan 3 casas de la zona',
  razones: { recompra: 0, vecinos: 1, temporada: 0, rotacion: 0 },
});
const pedido = (cardCode, assignedVendor, extra = {}) => ({
  cardCode,
  assignedVendor,
  fecha: '2026-12-15',
  calculadoAt: '2026-12-15T08:00:00.000Z',
  nombre: `Casa ${cardCode}`,
  razonSocial: '',
  localidad: 'Ejemplo',
  provincia: 'Prueba',
  clienteNuevo: false,
  total: 1200000,
  historial: null,
  zona: {
    recId: `rec-20261215-${cardCode}-zona`,
    total: 1200000,
    texto: ['Texto de la IA.'],
    lineas: ['A', 'B', 'C'].map((s) => linea(s)),
    suplentes: [linea('D')],
  },
  ...extra,
});
const ROLES = {
  ana: { role: 'vendedor', vendor: 'ANA' },
  beto: { role: 'vendedor', vendor: 'BETO' },
  iris: { role: 'interno', vendor: 'IRIS', partnerVendors: ['BETO'] },
  jefe: { role: 'gerente' },
  visor: { role: 'viewer' },
};

function armar({ flag = true, pilotos = ['*'], cambios = {}, stock = null } = {}) {
  const estado = {
    'app_config/feature_flags': { pedidos_recomendados_enabled: flag },
    'app_config/recomendados_config': { pilotos },
    'app_config/stock_snapshot': {
      warehouseBreakdown: JSON.stringify(
        Object.fromEntries(['A', 'B', 'C', 'D'].map((s) => [s, { 11: 50 }]))
      ),
      asignadasBySku: '{}',
      confirmadasBySku: '{}',
    },
    'app_config/price_list': { prices: { A: 100000, B: 100000, C: 100000, D: 100000 } },
    'pedidos_recomendados/C1': pedido('C1', 'ANA'),
    'pedidos_recomendados/C2': pedido('C2', 'BETO', { total: 3000000 }),
    'pedidos_recomendados/C3': pedido('C3', 'ANA', { fecha: '2026-12-10' }),
    ...cambios,
  };
  const consulta = (col, filtros = []) => ({
    where: (campo, op, valor) => consulta(col, [...filtros, [campo, op, valor]]),
    get: async () => ({
      docs: Object.entries(estado)
        .filter(([r]) => r.startsWith(`${col}/`))
        .map(([, d]) => ({ data: () => d }))
        .filter((d) =>
          filtros.every(([c, op, v]) =>
            op === 'in' ? v.includes(d.data()[c]) : (d.data()[c] ?? null) === v
          )
        ),
    }),
  });
  const db = {
    doc: (ruta) => ({
      get: async () => ({ data: () => estado[ruta] }),
      set: async (d) => {
        estado[ruta] = d;
      },
    }),
    collection: (col) => consulta(col),
  };
  const deps = {
    db,
    getUserRole: async (uid) => ROLES[uid],
    stockEnVivo: vi.fn(async () => stock),
    now: () => AHORA,
  };
  const pedir = (uid, data) => consultarRecomendados(deps, { auth: uid ? { uid } : null, data });
  return { estado, deps, pedir };
}
const codigos = (r) => r.pedidos.map((p) => p.cardCode);

describe('acceso', () => {
  it('el espejo de la app es igual', () => {
    const leer = (f) => readFileSync(f, 'utf8').replace(/Espejo exacto en \S+/, '');
    expect(leer('src/pure/recomendados-acceso.js')).toBe(
      leer('functions/core/recomendados-acceso.js')
    );
  });

  it.each([
    ['apagado, ni admin', false, ['*'], 'admin', '', false],
    ['admin siempre que esté prendido', true, [], 'admin', '', true],
    ['vendedor que no está en la prueba', true, ['BETO'], 'vendedor', 'ANA', false],
    ['vendedor de prueba', true, ['ANA'], 'vendedor', ' ana ', true],
    ['sin lista no se abre a vendedores', true, undefined, 'vendedor', 'ANA', false],
    ['vendedor sin cartera', true, [''], 'vendedor', '', false],
    ['otro rol', true, ['*'], 'viewer', 'ANA', false],
  ])('%s', (_n, flag, pilotos, rol, vendedor, esperado) => {
    const flags = { pedidos_recomendados_enabled: flag };
    expect(puedeVerRecomendados({ flags, config: { pilotos }, rol, vendedor })).toBe(esperado);
  });

  it('el servidor rechaza aunque el navegador insista', async () => {
    for (const accion of ['lista', 'detalle']) {
      const data = { accion, cardCode: 'C1', tipo: 'zona', vendedor: 'ANA' };
      const negado = { code: 'permission-denied' };
      await expect(armar({ flag: false }).pedir('jefe', data)).rejects.toMatchObject(negado);
      await expect(armar({ pilotos: ['BETO'] }).pedir('ana', data)).rejects.toMatchObject(negado);
      await expect(armar().pedir('visor', data)).rejects.toMatchObject(negado);
      await expect(armar().pedir(null, data)).rejects.toMatchObject({ code: 'unauthenticated' });
    }
  });
});

describe('lista', () => {
  it('cada uno ve lo suyo y no aparecen los vencidos', async () => {
    const { pedir } = armar();
    expect(codigos(await pedir('ana', { accion: 'lista', vendedor: 'BETO' }))).toEqual(['C1']);
    expect(codigos(await pedir('beto', { accion: 'lista' }))).toEqual(['C2']);
    expect(codigos(await pedir('iris', { accion: 'lista' }))).toEqual(['C2']);
    expect(codigos(await pedir('jefe', { accion: 'lista' }))).toEqual(['C2', 'C1']);
  });
  it('no manda los artículos ni el puntaje', async () => {
    const r = await armar().pedir('ana', { accion: 'lista' });
    expect(r.pedidos[0]).toMatchObject({
      historial: null,
      zona: { articulos: 3, total: 1200000, orden: null },
    });
    expect(JSON.stringify(r)).not.toMatch(/puntaje|razones|lineas/);
  });
});

describe('formato anterior', () => {
  const viejo = pedido('C1', 'ANA', {
    zona: undefined,
    historial: undefined,
    lineas: [linea('A')],
  });
  it('no se muestra ni rompe la lista', async () => {
    const { pedir } = armar({ cambios: { 'pedidos_recomendados/C1': viejo } });
    expect(codigos(await pedir('jefe', { accion: 'lista' }))).toEqual(['C2']);
    await expect(
      pedir('jefe', { accion: 'detalle', cardCode: 'C1', tipo: 'zona' })
    ).rejects.toMatchObject({ code: 'not-found' });
  });
});

describe('detalle', () => {
  const ver = { accion: 'detalle', cardCode: 'C1', tipo: 'zona' };

  it('pide un tipo válido, y avisa si el cliente no tiene ese pedido', async () => {
    const { pedir } = armar();
    for (const tipo of [undefined, 'otro', '__proto__']) {
      await expect(pedir('ana', { ...ver, tipo })).rejects.toMatchObject({
        code: 'invalid-argument',
      });
    }
    await expect(pedir('ana', { ...ver, tipo: 'historial' })).rejects.toMatchObject({
      code: 'not-found',
    });
  });

  it('un vendedor no abre un cliente de otro, y no se entera de que existe', async () => {
    const { pedir, estado } = armar();
    const ajeno = await pedir('beto', ver).catch((e) => e);
    const inexistente = await pedir('beto', { ...ver, cardCode: 'C99' }).catch((e) => e);
    expect(ajeno.code).toBe('not-found');
    expect(ajeno.message).toBe(inexistente.message);
    expect(Object.keys(estado).some((r) => r.includes('eventos'))).toBe(false);
  });

  it('sin cambios devuelve el pedido guardado y lo marca como visto una vez', async () => {
    const { pedir, estado } = armar();
    const r = await pedir('ana', ver);
    await pedir('ana', ver);
    expect(r).toMatchObject({ total: 1200000, bajoElMinimo: false, stockEnVivo: false });
    expect(r).toMatchObject({ tipo: 'zona', bajoPorStock: false, minimoArticulos: 3 });
    expect(r.texto).toEqual(['Texto de la IA.']);
    expect(r.lineas[0]).toMatchObject({ sku: 'A', cantidad: 4, libre: 50 });
    const eventos = Object.keys(estado).filter((x) => x.includes('eventos'));
    expect(eventos).toEqual(['pedidos_recomendados_eventos/rec-20261215-C1-zona-vista-ana']);
  });

  it('usa el stock del momento menos lo reservado, y el precio vigente', async () => {
    const { pedir, estado } = armar({ stock: { A: 5, B: 50, C: 50 } });
    estado['app_config/stock_snapshot'].asignadasBySku = '{"A":2}';
    estado['app_config/stock_snapshot'].confirmadasBySku = '{"A":1}';
    estado['app_config/price_list'].prices.B = 120000;
    const r = await pedir('ana', ver);
    expect(r.stockEnVivo).toBe(true);
    expect(r.lineas[0]).toMatchObject({ sku: 'A', cantidad: 2, libre: 2, importe: 200000 });
    expect(r.lineas[1]).toMatchObject({ sku: 'B', precio: 120000, importe: 480000 });
  });

  it('saca lo que el cliente pidió hoy, completa y no nombra lo que ya no está', async () => {
    const { pedir } = armar({
      cambios: {
        'revision_waitlist/W1': { clientCardCode: 'C1', items: [{ code: 'A' }] },
        'revision_waitlist/W2': { clientCardCode: 'C2', items: [{ code: 'B' }] },
      },
    });
    const r = await pedir('ana', ver);
    expect(r.lineas.map((l) => l.sku)).toEqual(['B', 'C', 'D']);
    expect(r.texto).toEqual(['Para sumar: 3 artículos que ya llevan otras casas.']);
  });

  it('si la consulta en vivo falla usa la última foto', async () => {
    const { pedir, deps } = armar();
    deps.stockEnVivo.mockRejectedValue(new Error('sin SAP'));
    expect(await pedir('ana', ver)).toMatchObject({ stockEnVivo: false, total: 1200000 });
  });

  it('avisa si quedó por debajo del mínimo', async () => {
    const r = await armar({ stock: { A: 4, B: 0, C: 0, D: 1 } }).pedir('ana', ver);
    expect(r).toMatchObject({ total: 500000, bajoElMinimo: true, bajoPorStock: true });
  });

  it('un pedido que ya era chico no culpa al stock', async () => {
    const { pedir, estado } = armar();
    Object.assign(estado['pedidos_recomendados/C1'].zona, {
      total: 400000,
      lineas: [linea('A')],
      suplentes: [],
    });
    expect(await pedir('ana', ver)).toMatchObject({
      total: 400000,
      bajoElMinimo: true,
      bajoPorStock: false,
    });
  });

  it('rechaza códigos raros y acciones desconocidas', async () => {
    const { pedir } = armar();
    for (const data of [{ ...ver, cardCode: '../roles/x' }, { accion: 'borrar' }, {}]) {
      await expect(pedir('ana', data)).rejects.toMatchObject({ code: 'invalid-argument' });
    }
  });
});

it('ponerAlDia no completa si ya llega al mínimo', () => {
  const r = ponerAlDia({
    lineas: [linea('A'), linea('B')],
    suplentes: [linea('C')],
    libre: () => 10,
    precio: () => 100000,
    pendientes: new Set(),
    minimoArs: 800000,
  });
  expect(r).toMatchObject({ total: 800000, quitados: 0 });
  expect(r.lineas).toHaveLength(2);
});
