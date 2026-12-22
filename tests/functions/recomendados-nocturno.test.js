import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  controlarCantidad,
  correrRecomendados,
  ESQUEMA_HISTORIAL,
  filasHistorial,
  idRecomendacion,
} from '../../functions/core/recomendados-nocturno-core.js';
import { conCambios } from '../fixtures/firestore-falso.js';

const HOY = '2026-12-15';
const AHORA = Date.parse('2026-12-15T08:00:00Z');

/** Base en memoria: solo lo que usa la corrida. */
function base(inicial = {}) {
  const estado = structuredClone(inicial);
  const ref = (ruta) => ({
    ruta,
    get: async () => ({ data: () => structuredClone(estado[ruta]) }),
    update: async (d) => {
      if (!estado[ruta]) throw new Error('NOT_FOUND');
      estado[ruta] = conCambios(estado[ruta], d);
    },
  });
  const db = {
    doc: ref,
    collection: (col) => ({
      doc: (id) => ref(`${col}/${id}`),
      get: async () => ({
        docs: Object.keys(estado)
          .filter((r) => r.startsWith(`${col}/`))
          .map((r) => ({ id: r.slice(col.length + 1), data: () => structuredClone(estado[r]) })),
      }),
    }),
    batch: () => {
      const ops = [];
      return {
        set: (r, d) => ops.push(() => (estado[r.ruta] = structuredClone(d))),
        delete: (r) => ops.push(() => delete estado[r.ruta]),
        commit: async () => {
          for (const op of ops) op();
        },
      };
    },
  };
  return { db, estado };
}

/** Cuatro casas de la misma localidad; la primera nunca compró. */
function datos() {
  const clientes = ['C1', 'C2', 'C3', 'C4'].map((cardCode) => ({
    cardCode,
    nombre: `Casa ${cardCode}`,
    localidad: 'Ejemplo',
    provincia: 'Prueba',
    vendedor: cardCode === 'C4' ? 'BETO' : 'ANA',
  }));
  const articulos = ['ALFA', 'BRAVO', 'CHARLY', 'DELTA'].map((m) => ({
    sku: `S-${m}`,
    desc: `REEL ${m}`,
    precio: 100000,
    libre: 100,
  }));
  const ventas = ['C2', 'C3', 'C4'].flatMap((cc) =>
    articulos.map((a) => ({
      cc,
      sku: a.sku,
      fecha: '2026-08-01',
      doc: `F-${cc}`,
      tipo: 'INVOICE',
      uds: 5,
      ars: 500000,
    }))
  );
  return { hoy: HOY, clientes, articulos, ventas, pendientes: new Map(), centros: [] };
}

// Acá cada cliente tiene un solo grupo de artículos: una línea.
const IA = { lineas: ['Los reels Alfa son buena opción para la zona.'] };
const correr = (b, extra = {}) => {
  const deps = {
    db: b.db,
    bq: null,
    leer: vi.fn(async () => ({ datos: datos(), config: {} })),
    guardarHistorial: vi.fn(async () => {}),
    redactar: vi.fn(async () => IA),
    now: () => AHORA,
    ...extra,
  };
  return correrRecomendados(deps).then((r) => ({ r, deps }));
};
const pedido = (b, cc) => b.estado[`pedidos_recomendados/${cc}`];

describe('correrRecomendados', () => {
  it('guarda un pedido por cliente, con su vendedor, y el historial del día', async () => {
    const b = base();
    const { r, deps } = await correr(b);
    expect(r).toEqual({ errores: 0, detalle: '3 de historial y 1 de zona para 4 clientes' });
    expect(pedido(b, 'C1')).toMatchObject({
      assignedVendor: 'ANA',
      fecha: HOY,
      clienteNuevo: true,
      historial: null,
      zona: { recId: 'rec-20261215-C1-zona', texto: IA.lineas, textoOrigen: 'ia' },
    });
    expect(pedido(b, 'C2')).toMatchObject({
      zona: null,
      historial: { recId: 'rec-20261215-C2-historial' },
    });
    expect(pedido(b, 'C4').assignedVendor).toBe('BETO');
    const [fecha, filas] = deps.guardarHistorial.mock.calls[0];
    expect(fecha).toBe(HOY);
    expect(filas.map((f) => f.tipo).sort()).toEqual([
      'historial',
      'historial',
      'historial',
      'zona',
    ]);
  });

  it('borra el pedido de quien ya no tiene recomendación', async () => {
    const b = base({ 'pedidos_recomendados/VIEJO': { fecha: '2026-12-14' } });
    await correr(b);
    expect(pedido(b, 'VIEJO')).toBeUndefined();
    expect(pedido(b, 'C1')).toBeDefined();
  });

  it('repetir la corrida da lo mismo y no vuelve a pedir textos', async () => {
    const b = base();
    await correr(b);
    const antes = structuredClone(b.estado);
    const { deps } = await correr(b);
    expect(b.estado).toEqual(antes);
    expect(deps.redactar).not.toHaveBeenCalled();
  });

  it('repetirla en el día no borra que ya se envió; al otro día arranca de nuevo', async () => {
    const b = base();
    await correr(b);
    const enviado = { at: 'x', orderNumber: '801', sumado: false };
    pedido(b, 'C2').historial.enviado = enviado;
    await correr(b);
    expect(pedido(b, 'C2').historial.enviado).toEqual(enviado);
    pedido(b, 'C2').historial.recId = 'rec-20261214-otro';
    await correr(b);
    expect(pedido(b, 'C2').historial.enviado).toBeUndefined();
  });

  it('lo enviado hoy sigue a la vista aunque ya no se recomiende', async () => {
    const b = base();
    await correr(b);
    pedido(b, 'C2').historial.enviado = { at: 'x', orderNumber: '801', sumado: false };
    const antes = structuredClone(pedido(b, 'C2'));
    // Lo enviado quedó en espera: el cálculo ya no lo ofrece.
    const d = datos();
    d.pendientes = new Map([['C2', new Set(d.articulos.map((a) => a.sku))]]);
    await correr(b, { leer: async () => ({ datos: d, config: {} }) });
    expect(pedido(b, 'C2')).toEqual(antes);
  });

  it('si la IA falla quedan los pedidos con su texto fijo y deja de insistir', async () => {
    const b = base();
    const redactar = vi.fn(async () => {
      throw new Error('sin servicio');
    });
    const { r } = await correr(b, { redactar });
    expect(r.errores).toBe(0);
    expect(r.detalle).toContain('la IA no respondió');
    expect(pedido(b, 'C1')).toMatchObject({ zona: { textoOrigen: 'fijo' } });
    expect(pedido(b, 'C1').zona.texto[0]).toMatch(/^Para sumar: \d+ artículos/);
  });

  it('descarta lo que la IA inventa', async () => {
    const b = base();
    await correr(b, { redactar: async () => ({ lineas: ['Puede sumar 99 reels Alfa.'] }) });
    expect(pedido(b, 'C1').zona.textoOrigen).toBe('fijo');
  });

  it('si la primera frase no sirve pide otra, una sola vez', async () => {
    const b = base();
    const redactar = vi
      .fn(async () => IA)
      .mockResolvedValueOnce({ lineas: ['Llegó el reel Alfa.'] });
    await correr(b, { redactar });
    expect(redactar).toHaveBeenCalledTimes(5);
    const partes = Object.values(b.estado).map((d) => d.historial || d.zona);
    expect(partes.filter((x) => x.textoOrigen === 'ia')).toHaveLength(4);

    const siempreMal = vi.fn(async () => ({ lineas: ['Llegó el reel Alfa.'] }));
    await correr(base(), { redactar: siempreMal });
    expect(siempreMal).toHaveBeenCalledTimes(8);
  });

  it('no pide textos si ya se acabó el tiempo', async () => {
    const { deps } = await correr(base(), { maximoMs: 0 });
    expect(deps.redactar).not.toHaveBeenCalled();
  });

  it('si falla el historial avisa, pero los pedidos quedan', async () => {
    const b = base();
    const { r } = await correr(b, {
      guardarHistorial: async () => {
        throw new Error('sin permiso');
      },
    });
    expect(r.errores).toBe(1);
    expect(pedido(b, 'C1')).toBeDefined();
  });

  it('si salen menos de la mitad que ayer no toca nada', async () => {
    const inicial = Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [
        `pedidos_recomendados/V${i}`,
        { fecha: '2026-12-14', total: i },
      ])
    );
    const b = base(inicial);
    const guardarHistorial = vi.fn();
    await expect(correr(b, { guardarHistorial })).rejects.toThrow('no se guardó');
    expect(b.estado).toEqual(inicial);
    expect(guardarHistorial).not.toHaveBeenCalled();
  });

  it('en pausa no lee ni escribe', async () => {
    const b = base({ 'app_config/recomendados_config': { pausado: true } });
    const { r, deps } = await correr(b);
    expect(r).toEqual({ detalle: 'en pausa' });
    expect(deps.leer).not.toHaveBeenCalled();
  });
});

describe('controlarCantidad', () => {
  const previos = (n, fecha) => Array.from({ length: n }, () => ({ fecha }));
  it('acepta la mitad justa y rechaza menos', () => {
    expect(() => controlarCantidad(5, previos(10, '2026-12-14'), HOY)).not.toThrow();
    expect(() => controlarCantidad(4, previos(10, '2026-12-14'), HOY)).toThrow();
  });
  it('no protege pedidos vencidos, para no quedar trabado', () => {
    expect(() => controlarCantidad(1, previos(10, '2026-12-01'), HOY)).not.toThrow();
  });
  it('nunca acepta cero', () => {
    expect(() => controlarCantidad(0, [], HOY)).toThrow();
  });
});

it('el identificador sirve para pasar el pedido a la espera', () => {
  expect(idRecomendacion('C/1 a', HOY, 'historial')).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
});

it('las filas del historial tienen exactamente las columnas del esquema', () => {
  const l = { sku: 'S', cantidad: 1, precio: 1, importe: 1, puntaje: 1 };
  const razones = { recompra: 1, vecinos: 0, temporada: 0, rotacion: 0 };
  const [fila] = filasHistorial(
    [{ cardCode: 'C1', radioKm: null, historial: null, zona: { lineas: [{ ...l, razones }] } }],
    HOY
  );
  const nombres = (c) => c.map((x) => x.name).sort();
  expect(Object.keys(fila).sort()).toEqual(nombres(ESQUEMA_HISTORIAL));
  const lineas = ESQUEMA_HISTORIAL.find((c) => c.name === 'lineas').fields;
  expect(Object.keys(fila.lineas[0]).sort()).toEqual(nombres(lineas));
});

it('la carga del historial acepta la columna nueva', () => {
  const src = readFileSync('functions/index.js', 'utf8');
  const carga = src.slice(
    src.indexOf('recomendados_historial$'),
    src.indexOf('fields: ESQUEMA_HISTORIAL')
  );
  expect(carga).toContain("schemaUpdateOptions: ['ALLOW_FIELD_ADDITION']");
});

it('ningún módulo del cálculo conoce a SAP ni a la lista de espera para escribir', () => {
  for (const f of ['core', 'datos', 'nocturno-core', 'textos-core']) {
    const src = readFileSync(`functions/core/recomendados-${f}.js`, 'utf8');
    expect(src).not.toMatch(/from '\.\/(sap-|guardar-carga|commit-)/);
    expect(src).not.toMatch(/sapPost|sapLogin|serviceLayer/);
  }
});
