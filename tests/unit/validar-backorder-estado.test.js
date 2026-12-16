// @ts-check
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validarDecisiones } from '../../functions/core/backorder-carga-io.js';
import {
  abrirValidarBackorder,
  atajos,
  cambiar,
  desestimarTodas,
  detalle,
  estadoInicial,
  evaluar,
  recorte,
  resumen,
  salida,
} from '../../src/domains/validar-backorder.js';
import * as T from '../../src/pure/backorder-carga-texts.js';

const { resultado } = T;

/** @param {any} [extra] */
const fila = (extra = {}) => {
  const f = {
    sku: 'REEL-1',
    desc: 'Reel de prueba',
    p: 45,
    w: 0,
    y: 10,
    libre: 0,
    eInicial: 0,
    asignadas: 0,
    posibleDuplicado: false,
    origenes: [
      { pedidoId: 'b', orderNumber: 2, fecha: '2026-11-08T15:00:00.000Z', qty: 15 },
      { pedidoId: 'a', orderNumber: 1, fecha: '2026-09-12T15:00:00.000Z', qty: 30 },
    ],
    ...extra,
  };
  return { ...f, x: f.p + f.w };
};
const otra = (extra = {}) => fila({ sku: 'OTRO-1', p: 6, y: 0, origenes: [], ...extra });

/** @param {any[]} repetidos @param {any[]} [otros] @param {Record<string, boolean>} [permisos] */
const datos = (repetidos, otros = [], permisos) => ({
  clientName: 'CLIENTE DE EJEMPLO',
  repetidos,
  otros,
  puedeBajar: permisos || Object.fromEntries([...repetidos, ...otros].map((f) => [f.sku, true])),
  skus: [],
});

/** @param {any} estado @param {string} [sku] */
const ver = (estado, sku = 'REEL-1') =>
  [...estado.repetidos, ...estado.otros].find((r) => r.fila.sku === sku);

describe('al abrir', () => {
  it('faltan todos los repetidos y no se puede guardar', () => {
    const s = estadoInicial(datos([fila(), fila({ sku: 'REEL-2', p: 12 })], [otra()]));
    expect(resumen(s)).toEqual({ faltan: 2, antes: 63, despues: 63, puedeGuardar: false });
    expect(s.cambiaron).toBe(false);
  });

  it('la entrega arranca en eInicial, con tope en lo que hay y en lo que pide', () => {
    expect(ver(estadoInicial(datos([fila({ libre: 40, eInicial: 7 })])))).toMatchObject({
      e: '7',
      q: '',
      tope: 40,
    });
    expect(ver(estadoInicial(datos([fila({ libre: 4, eInicial: 7 })])))).toMatchObject({
      e: '4',
      tope: 4,
    });
    expect(ver(estadoInicial(datos([fila({ libre: 400 })]))).tope).toBe(55);
  });
});

describe('cambiar', () => {
  const abierto = estadoInicial(datos([fila()], [otra()]));

  it('20 en 45+10: decidido, de 45 a 20', () => {
    const s = cambiar(estadoInicial(datos([fila()])), 'REEL-1', { q: '20' });
    expect(resumen(s)).toEqual({ faltan: 0, antes: 45, despues: 20, puedeGuardar: true });
    expect(salida(s)).toEqual({
      decisiones: [{ sku: 'REEL-1', e: 0, q: 20, xVisto: 45 }],
      otros: [],
    });
  });

  it('0 escrito es una decisión', () => {
    expect(resumen(cambiar(abierto, 'REEL-1', { q: '0' }))).toMatchObject({
      faltan: 0,
      despues: 6,
      puedeGuardar: true,
    });
  });

  it.each(['', ' ', '-1', '1,5', '1.5', '1e1', '0x5', 'abc', '56'])(
    '%j no decide ni habilita guardar',
    (q) => {
      const s = cambiar(abierto, 'REEL-1', { q });
      expect(resumen(s)).toEqual({ faltan: 1, antes: 51, despues: 51, puedeGuardar: false });
    }
  );

  it('vaciar un campo decidido vuelve a dejarlo sin decidir', () => {
    const s = cambiar(cambiar(abierto, 'REEL-1', { q: '20' }), 'REEL-1', { q: '' });
    expect(evaluar(ver(s))).toEqual({ ok: false, motivo: null, campo: null });
    expect(resumen(s).faltan).toBe(1);
  });

  it('no modifica el estado anterior', () => {
    cambiar(abierto, 'REEL-1', { q: '20' });
    expect(ver(abierto).q).toBe('');
  });

  it('informa el motivo y el campo del error', () => {
    const s = estadoInicial(datos([fila({ libre: 5 })]));
    const de = (/** @type {any} */ c) => evaluar(ver(cambiar(s, 'REEL-1', c)));
    expect(de({ q: '1,5' })).toEqual({ ok: false, motivo: 'NUMERO', campo: 'q' });
    expect(de({ q: '56' })).toEqual({ ok: false, motivo: 'MAXIMO', campo: 'q' });
    expect(de({ e: '-1' })).toEqual({ ok: false, motivo: 'NUMERO', campo: 'e' });
    expect(de({ e: '6' })).toEqual({ ok: false, motivo: 'STOCK', campo: 'e' });
    expect(de({ e: '' })).toEqual({ ok: false, motivo: null, campo: null });
  });
});

describe('entregar ahora', () => {
  const s = estadoInicial(datos([fila({ libre: 40 })]));

  it('e:10 propone q:35', () => {
    const r = cambiar(s, 'REEL-1', { e: 10 });
    expect(ver(r).q).toBe('35');
    expect(salida(r).decisiones).toEqual([{ sku: 'REEL-1', e: 10, q: 35, xVisto: 45 }]);
  });

  it('la propuesta sigue a lo que se tipea y nunca es negativa', () => {
    const uno = cambiar(s, 'REEL-1', { e: '1' });
    expect(ver(uno).q).toBe('44');
    expect(ver(cambiar(uno, 'REEL-1', { e: '12' })).q).toBe('33');
    const chico = estadoInicial(datos([fila({ p: 3, libre: 40 })]));
    expect(ver(cambiar(chico, 'REEL-1', { e: '8' })).q).toBe('0');
  });

  it('no pisa lo escrito a mano', () => {
    const r = cambiar(cambiar(s, 'REEL-1', { q: '20' }), 'REEL-1', { e: '10' });
    expect(ver(r)).toMatchObject({ e: '10', q: '20' });
  });

  it('un campo que se vació a mano vuelve a aceptar la propuesta', () => {
    const r = cambiar(cambiar(s, 'REEL-1', { q: '20' }), 'REEL-1', { q: '' });
    expect(ver(cambiar(r, 'REEL-1', { e: '10' })).q).toBe('35');
  });

  it('con la entrega vacía o imposible retira la propuesta', () => {
    const r = cambiar(s, 'REEL-1', { e: '10' });
    for (const e of ['', '41', '2,5']) {
      const roto = cambiar(r, 'REEL-1', { e });
      expect(ver(roto).q).toBe('');
      expect(resumen(roto).puedeGuardar).toBe(false);
    }
  });

  it('sin stock libre no hay entrega', () => {
    const r = cambiar(estadoInicial(datos([fila()])), 'REEL-1', { e: 10 });
    expect(ver(r)).toMatchObject({ e: '0', q: '' });
  });

  it('en Generar Backorder la entrega es siempre 0, aunque haya stock', () => {
    const g = estadoInicial(datos([fila({ libre: 40, eInicial: 7 })]), undefined, {
      sinEntrega: true,
    });
    const r = cambiar(cambiar(g, 'REEL-1', { e: 10 }), 'REEL-1', { q: '55' });
    expect(ver(r).tope).toBe(0);
    expect(salida(r).decisiones[0]).toMatchObject({ e: 0, q: 55 });
  });
});

describe('desestimar todas', () => {
  it('deja cada repetido en e:0, q:x y no toca los otros', () => {
    const s = cambiar(
      estadoInicial(datos([fila({ libre: 40 }), fila({ sku: 'REEL-2', p: 12 })], [otra()])),
      'REEL-1',
      { e: '10' }
    );
    expect(salida(desestimarTodas(s))).toEqual({
      decisiones: [
        { sku: 'REEL-1', e: 0, q: 45, xVisto: 45 },
        { sku: 'REEL-2', e: 0, q: 12, xVisto: 12 },
      ],
      otros: [],
    });
  });
});

describe('entrega ya decidida en la orden en espera', () => {
  const con = (/** @type {any} */ extra, /** @type {any} */ opts) =>
    estadoInicial(datos([fila({ libre: 40, eInicial: 5, ...extra })]), undefined, opts);

  it('desestimar y sumar la conservan', () => {
    expect(atajos(ver(con({})))).toEqual({
      desestimar: { e: 5, q: 40 },
      sumar: { e: 5, q: 50 },
    });
    expect(salida(desestimarTodas(con({}))).decisiones).toEqual([
      { sku: 'REEL-1', e: 5, q: 40, xVisto: 45 },
    ]);
  });

  it('con tope en el stock, y 0 si no hay o si no se entrega', () => {
    expect(atajos(ver(con({ libre: 3 })))).toEqual({
      desestimar: { e: 3, q: 42 },
      sumar: { e: 3, q: 52 },
    });
    const sinNada = { desestimar: { e: 0, q: 45 }, sumar: { e: 0, q: 55 } };
    expect(atajos(ver(con({ libre: 0 })))).toEqual(sinNada);
    expect(atajos(ver(con({}, { sinEntrega: true })))).toEqual(sinNada);
    expect(atajos(ver(con({ eInicial: 0 })))).toEqual(sinNada);
  });

  it('desestimar nunca pasa de lo que ya tenía', () => {
    expect(atajos(ver(con({ p: 3 })))).toEqual({
      desestimar: { e: 3, q: 0 },
      sumar: { e: 5, q: 8 },
    });
  });

  it('los botones lo dicen solo si se entrega algo', () => {
    expect(T.botonDesestimar({ e: 5, q: 40 })).toBe('Desestimar nuevas (se entregan 5, quedan 40)');
    expect(T.botonSumar({ e: 1, q: 1 })).toBe('Sumar (se entrega 1, queda 1)');
    expect(T.botonDesestimar({ e: 0, q: 45 })).toBe('Desestimar nuevas (quedan 45)');
    expect(T.botonSumar({ e: 0, q: 55 })).toBe('Sumar (quedan 55)');
  });

  it('avisa si el stock la recorta', () => {
    const aviso = (/** @type {any} */ extra, /** @type {any} */ opts) =>
      T.entregaRecortada(recorte(ver(con(extra, opts))));
    expect(aviso({ libre: 0 })).toBe(
      'La orden en espera tenía 5 para entregar, pero ya no hay stock.'
    );
    expect(aviso({ libre: 3 })).toBe(
      'La orden en espera tenía 5 para entregar, pero solo hay 3 en stock.'
    );
    expect(aviso({ p: 1, y: 2 })).toBe(
      'La orden en espera tenía 5 para entregar, pero ahora el máximo es 3.'
    );
    expect(aviso({})).toBe('');
    expect(aviso({ libre: 0 }, { sinEntrega: true })).toBe('');
  });
});

describe('sin permiso para bajar', () => {
  const s = estadoInicial(datos([fila({ libre: 40 })], [otra()], {}));

  it('44 no se acepta, 45 y 55 sí', () => {
    expect(evaluar(ver(cambiar(s, 'REEL-1', { q: '44' })))).toEqual({
      ok: false,
      motivo: 'SIN_PERMISO',
      campo: 'q',
    });
    expect(resumen(cambiar(s, 'REEL-1', { q: '45' })).puedeGuardar).toBe(true);
    expect(resumen(cambiar(s, 'REEL-1', { q: '55' })).puedeGuardar).toBe(true);
  });

  it('puede entregar: lo entregado cuenta para el mínimo', () => {
    expect(resumen(cambiar(s, 'REEL-1', { e: '10' })).puedeGuardar).toBe(true);
  });

  it('los otros productos son solo lectura', () => {
    const r = cambiar(cambiar(s, 'OTRO-1', { q: '0' }), 'REEL-1', { q: '45' });
    expect(salida(r).otros).toEqual([]);
    expect(resumen(r)).toMatchObject({ despues: 51, puedeGuardar: true });
  });
});

describe('otros productos', () => {
  const s = cambiar(estadoInicial(datos([fila()], [otra(), otra({ sku: 'OTRO-2' })])), 'REEL-1', {
    q: '45',
  });

  it('salen solo los que cambiaron', () => {
    const r = cambiar(cambiar(s, 'OTRO-1', { q: '2' }), 'OTRO-2', { q: '6' });
    expect(salida(r).otros).toEqual([{ sku: 'OTRO-1', q: 2, xVisto: 6 }]);
    expect(resumen(r)).toEqual({ faltan: 0, antes: 57, despues: 53, puedeGuardar: true });
  });

  it.each(['', '7', '-1'])('%j no deja guardar', (q) => {
    expect(resumen(cambiar(s, 'OTRO-1', { q }))).toMatchObject({
      faltan: 1,
      despues: 57,
      puedeGuardar: false,
    });
  });
});

describe('previas, después de un STALE', () => {
  const previas = [
    { sku: 'REEL-1', e: 0, q: 20, xVisto: 45 },
    { sku: 'REEL-2', e: 0, q: 12, xVisto: 12 },
  ];

  it('conserva solo las filas cuyo x no cambió', () => {
    const s = estadoInicial(datos([fila(), fila({ sku: 'REEL-2', p: 9 })]), previas);
    expect(ver(s)).toMatchObject({ q: '20', cambio: false });
    expect(ver(s, 'REEL-2')).toMatchObject({ q: '', cambio: true });
    expect(resumen(s).faltan).toBe(1);
    expect(s.cambiaron).toBe(true);
  });

  it('un repetido que antes no estaba queda sin decidir y marcado', () => {
    const s = estadoInicial(datos([fila(), fila({ sku: 'REEL-3' })]), [previas[0]]);
    expect(ver(s, 'REEL-3')).toMatchObject({ q: '', cambio: true });
  });

  it('acepta el resultado completo y conserva también los otros', () => {
    const data = datos([fila()], [otra(), otra({ sku: 'OTRO-2', p: 5 })]);
    const s = estadoInicial(data, {
      decisiones: [previas[0]],
      otros: [
        { sku: 'OTRO-1', q: 2, xVisto: 6 },
        { sku: 'OTRO-2', q: 2, xVisto: 6 },
      ],
    });
    expect(ver(s, 'OTRO-1')).toMatchObject({ q: '2', cambio: false });
    expect(ver(s, 'OTRO-2')).toMatchObject({ q: '5', cambio: true });
  });

  it('si bajó el stock conserva los valores pero pide corregirlos', () => {
    const p = [{ sku: 'REEL-1', e: 10, q: 35, xVisto: 45 }];
    const s = estadoInicial(datos([fila({ libre: 4 })]), p);
    expect(ver(s)).toMatchObject({ e: '10', q: '35' });
    expect(evaluar(ver(s))).toMatchObject({ motivo: 'STOCK', campo: 'e' });
    expect(s.cambiaron).toBe(true);
  });

  it('si ya no queda stock para la entrega decidida, vuelve a preguntar', () => {
    const s = estadoInicial(datos([fila()]), [{ sku: 'REEL-1', e: 10, q: 35, xVisto: 45 }]);
    expect(ver(s)).toMatchObject({ e: '0', q: '', cambio: true });
  });

  it('una propuesta conservada sigue a la entrega al corregirla', () => {
    const p = [{ sku: 'REEL-1', e: 10, q: 35, xVisto: 45 }];
    const s = estadoInicial(datos([fila({ libre: 4 })]), p);
    expect(ver(cambiar(s, 'REEL-1', { e: '4' }))).toMatchObject({ e: '4', q: '41' });
  });

  it('lo escrito a mano se conserva al corregir la entrega', () => {
    const p = [{ sku: 'REEL-1', e: 10, q: 20, xVisto: 45 }];
    const s = estadoInicial(datos([fila({ libre: 4 })]), p);
    expect(ver(cambiar(s, 'REEL-1', { e: '4' }))).toMatchObject({ e: '4', q: '20' });
  });

  it('un otro que pasó a solo lectura vuelve a lo que tiene y no se envía', () => {
    const s = estadoInicial(datos([fila()], [otra()], { 'REEL-1': true }), {
      decisiones: [previas[0]],
      otros: [{ sku: 'OTRO-1', q: 2, xVisto: 6 }],
    });
    expect(ver(s, 'OTRO-1')).toMatchObject({ q: '6', cambio: true });
    expect(s.cambiaron).toBe(true);
    expect(salida(s).otros).toEqual([]);
    expect(resumen(s)).toMatchObject({ despues: 26, puedeGuardar: true });
  });

  it('salida no incluye nunca un otro sin permiso', () => {
    const s = estadoInicial(datos([fila()], [otra()], {}));
    const forzado = { ...s, otros: s.otros.map((r) => ({ ...r, q: '2' })) };
    expect(salida(forzado).otros).toEqual([]);
  });

  it('con todo igual no avisa cambios', () => {
    const s = estadoInicial(datos([fila()]), [previas[0]]);
    expect(s.cambiaron).toBe(false);
    expect(resumen(s).puedeGuardar).toBe(true);
  });

  it('la marca se va al decidir', () => {
    const s = estadoInicial(datos([fila({ p: 50 })]), [previas[0]]);
    expect(ver(cambiar(s, 'REEL-1', { q: '20' })).cambio).toBe(false);
  });
});

describe('acuerdo con el servidor', () => {
  it('todo lo que la pantalla deja guardar, el servidor lo acepta, y al revés', () => {
    const otros = [otra()];
    for (const libre of [0, 3, 40]) {
      for (const puede of [true, false]) {
        const f = fila({ p: 5, w: 3, y: 4, libre });
        const permisos = { 'REEL-1': puede, 'OTRO-1': puede };
        const base = estadoInicial(datos([f], otros, permisos));
        for (let e = 0; e <= (libre ? 13 : 0); e++) {
          for (let q = 0; q <= 13; q++) {
            const s = cambiar(base, 'REEL-1', { e, q });
            const r = validarDecisiones({
              filas: { repetidos: [f], otros },
              ...salida(s),
              permisos,
            });
            expect(resumen(s).puedeGuardar, `${libre} ${puede} ${e} ${q}`).toBe(r.ok);
          }
        }
      }
    }
  });

  it('también al reabrir con previas y con una entrega ya decidida', () => {
    let guardables = 0;
    let trabados = 0;
    for (const libre of [0, 3, 40]) {
      for (const eInicial of [0, 2, 5]) {
        for (const puede of [true, false]) {
          for (const p of [5, 4]) {
            const f = fila({ p, w: 3, y: 4, libre, eInicial });
            const otros = [otra()];
            const permisos = { 'REEL-1': puede, 'OTRO-1': puede };
            const servidor = (/** @type {any} */ s) =>
              validarDecisiones({ filas: { repetidos: [f], otros }, ...salida(s), permisos });
            for (let e = 0; e <= 12; e++) {
              for (let q = 0; q + e <= 12; q++) {
                const s = estadoInicial(datos([f], otros, permisos), {
                  decisiones: [{ sku: 'REEL-1', e, q, xVisto: 8 }],
                  otros: [{ sku: 'OTRO-1', q: 2, xVisto: 6 }],
                });
                const caso = `libre ${libre} eIni ${eInicial} ${puede} p ${p} e ${e} q ${q}`;
                const { puedeGuardar } = resumen(s);
                if (puedeGuardar) guardables++;
                else trabados++;
                // Un campo vacío no se envía nunca: ahí no hay qué comparar.
                if (ver(s).q === '') expect(puedeGuardar, caso).toBe(false);
                else expect(puedeGuardar, caso).toBe(servidor(s).ok);
                const { desestimar, sumar } = atajos(ver(s));
                for (const c of [desestimar, sumar]) {
                  const t = cambiar(s, 'REEL-1', c);
                  expect(resumen(t).puedeGuardar, caso).toBe(true);
                  expect(servidor(t).ok, caso).toBe(true);
                }
                expect(servidor(desestimarTodas(s)).ok, caso).toBe(true);
              }
            }
          }
        }
      }
    }
    expect(guardables).toBeGreaterThan(0);
    expect(trabados).toBeGreaterThan(0);
  });
});

describe('explicación del resultado', () => {
  /** @param {any} f @param {any} c */
  const texto = (f, c) =>
    resultado(detalle(ver(cambiar(estadoInicial(datos([fila(f)])), 'REEL-1', c))));

  it('baja: dice de qué pedidos salen, del más nuevo al más viejo', () => {
    expect(texto({}, { q: '20' })).toBe(
      'El backorder pasa de 45 a 20. Se sacan 15 del pedido del 08/11 y 10 del pedido del 12/09. Se desestiman 10 nuevas.'
    );
  });

  it('primero sale lo que espera en la orden', () => {
    expect(texto({ w: 5 }, { q: '40' })).toBe(
      'El backorder pasa de 50 a 40. Se sacan 5 de la orden en espera y 5 del pedido del 08/11. Se desestiman 10 nuevas.'
    );
  });

  it('entrega: lo que sale del backorder se descuenta al confirmar', () => {
    expect(texto({ libre: 40 }, { e: '10' })).toBe(
      'Se entregan 10 ahora. El backorder pasa de 45 a 35 cuando se confirme la entrega.'
    );
  });

  it('entrega y deja lo que ya tenía: las nuevas restantes se desestiman', () => {
    expect(texto({ libre: 40 }, { e: 4, q: 45 })).toBe(
      'Se entregan 4 ahora. El backorder queda en 45. Se desestiman 6 nuevas.'
    );
  });

  it('sumar y desestimar', () => {
    expect(texto({}, { q: '55' })).toBe('El backorder pasa de 45 a 55.');
    expect(texto({ y: 1 }, { q: '45' })).toBe('El backorder queda en 45. Se desestima 1 nueva.');
  });

  it('separa lo que pasa al guardar de lo que pasa al confirmar', () => {
    expect(texto({ libre: 40 }, { e: 5, q: 30 })).toBe(
      'Al guardar, el backorder pasa de 45 a 35: se sacan 10 del pedido del 08/11. Al confirmarse la entrega de 5, queda en 30.'
    );
  });

  it('con una entrega que ya estaba decidida dice cuántas nuevas se desestiman', () => {
    expect(texto({ libre: 40, eInicial: 5 }, { e: 5, q: 40 })).toBe(
      'Se entregan 5 ahora. El backorder pasa de 45 a 40 cuando se confirme la entrega. Se desestiman 10 nuevas.'
    );
  });

  it('el máximo a entregar es uno solo: el menor entre stock y total', () => {
    const d = { x: 45, y: 10, e: 60 };
    expect(T.error('MAXIMO', 'e', { ...d, libre: 40 })).toBe('Como máximo podés entregar 40.');
    expect(T.error('STOCK', 'e', { ...d, libre: 40 })).toBe('Como máximo podés entregar 40.');
    expect(T.error('MAXIMO', 'e', { ...d, libre: 400 })).toBe('Como máximo podés entregar 55.');
  });

  it('avisa si se deja sin efecto una entrega ya prevista', () => {
    expect(texto({ libre: 40, eInicial: 5 }, { e: 0, q: 55 })).toBe(
      'El backorder pasa de 45 a 55. Ya no se entregan las 5 previstas.'
    );
  });

  it('sin decidir no explica nada', () => {
    expect(detalle(ver(estadoInicial(datos([fila()]))))).toBeNull();
  });
});

describe('pantalla', () => {
  const SRC = readFileSync('src/domains/validar-backorder.js', 'utf8');

  it('importar el módulo no necesita navegador', () => {
    expect(typeof abrirValidarBackorder).toBe('function');
    expect(readFileSync('src/main.js', 'utf8')).toContain(
      'window.abrirValidarBackorder = abrirValidarBackorder;'
    );
  });

  it('los textos del cliente y del producto nunca pasan por HTML', () => {
    expect(SRC).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
  });

  it('la hoja de estilo se carga, se cachea y se publica', () => {
    const hoja = 'styles/validar-backorder.css';
    const index = readFileSync('index.html', 'utf8');
    expect(index.indexOf(`href="./${hoja}"`)).toBeGreaterThan(
      index.indexOf('href="./styles/apple-global.css"')
    );
    expect(readFileSync('sw.js', 'utf8')).toContain(`'./${hoja}'`);
    expect(readFileSync('scripts/pages/build-pages-site.mjs', 'utf8')).toContain(`'${hoja}'`);
  });

  it('el botón Atrás del celular cierra esta pantalla y no la de abajo', () => {
    const shell = readFileSync('src/domains/mobile-shell.js', 'utf8');
    expect(shell).toContain('.vb-capa');
    expect(shell).toContain('.vb-volver');
  });
});
