// @ts-check
import { describe, expect, it } from 'vitest';
import { consultarPlanDemanda } from '../../functions/core/plan-demanda-consulta-core.js';
import { makeDb } from '../fixtures/firestore-falso.js';

const AHORA = Date.parse('2026-12-20T15:00:00Z');

/** @type {Record<string, any>} */
const ROLES = {
  ana: { role: 'vendedor', vendor: 'Vendedor Uno' },
  iris: { role: 'interno', vendor: 'Vendedor Dos', partnerVendors: ['VENDEDOR UNO'] },
  jefe: { role: 'gerente' },
  visor: { role: 'viewer' },
};

/** @param {{ flag?: any, config?: any, extra?: Record<string, any> }} o */
function armar({ flag = true, config = {}, extra = {} } = {}) {
  /** @type {Record<string, Record<string, any>>} */
  const estado = {
    app_config: {
      feature_flags: { plan_demanda_enabled: flag },
      plan_demanda_config: config,
    },
    product_catalog: {
      chunk_0: {
        items: [
          { code: 'A1', desc: 'Reel uno', fam: 'REELES' },
          { code: 'B2', desc: 'Caña dos', fam: 'CAÑAS' },
          { code: 'C3', desc: 'Reel tres', fam: 'REELES' },
        ],
      },
    },
    ...extra,
  };
  const { fbDb } = makeDb(estado);
  const deps = {
    db: fbDb,
    getUserRole: async (/** @type {string} */ uid) => ROLES[uid],
    now: () => AHORA,
  };
  const pedir = (/** @type {string|null} */ uid, /** @type {any} */ data) =>
    consultarPlanDemanda(deps, { auth: uid ? { uid } : null, data });
  return { estado, pedir };
}
const cambios = (/** @type {any} */ estado) => Object.values(estado.plan_demanda_cambios || {});

describe('permisos', () => {
  it('sin login', async () => {
    await expect(armar().pedir(null, { accion: 'mio' })).rejects.toMatchObject({
      code: 'unauthenticated',
    });
  });
  it('interruptor apagado', async () => {
    for (const uid of ['jefe', 'ana'])
      await expect(armar({ flag: false }).pedir(uid, { accion: 'mio' })).rejects.toMatchObject({
        code: 'permission-denied',
      });
  });
  it('un viewer no entra', async () => {
    await expect(armar().pedir('visor', { accion: 'mio' })).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });
  it('acción desconocida', async () => {
    await expect(armar().pedir('ana', { accion: 'borrarTodo' })).rejects.toMatchObject({
      code: 'invalid-argument',
    });
  });
});

describe('agregar y quitar', () => {
  it('agrega un artículo del catálogo y deja historial', async () => {
    const { estado, pedir } = armar();
    const r = await pedir('ana', { accion: 'agregar', itemCode: 'a1' });
    expect(r).toMatchObject({ itemCode: 'A1', desc: 'Reel uno', meses: {} });
    expect(estado.plan_demanda.VENDEDOR_UNO__A1).toMatchObject({
      vendorKey: 'VENDEDOR_UNO',
      itemCode: 'A1',
      activo: true,
      creadoPor: 'ana',
    });
    expect(cambios(estado)).toEqual([
      expect.objectContaining({
        tipo: 'agregar',
        mes: null,
        itemCode: 'A1',
        vendorKey: 'VENDEDOR_UNO',
      }),
    ]);
  });
  it('un artículo que no está en el catálogo', async () => {
    await expect(armar().pedir('ana', { accion: 'agregar', itemCode: 'Z9' })).rejects.toMatchObject(
      {
        code: 'not-found',
      }
    );
  });
  it('un código con caracteres raros', async () => {
    await expect(
      armar().pedir('ana', { accion: 'agregar', itemCode: 'a1 ; drop' })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });
  it('quitar conserva los meses y lo saca de la lista', async () => {
    const { estado, pedir } = armar();
    await pedir('ana', { accion: 'agregar', itemCode: 'A1' });
    await pedir('ana', { accion: 'guardarCelda', itemCode: 'A1', mes: '2027-09', cantidad: 30 });
    await pedir('ana', { accion: 'quitar', itemCode: 'A1' });
    expect(estado.plan_demanda.VENDEDOR_UNO__A1).toMatchObject({
      activo: false,
      meses: { '2027-09': 30 },
    });
    expect(cambios(estado).at(-1)).toMatchObject({ tipo: 'quitar', mes: null });
    expect((await pedir('ana', { accion: 'mio' })).articulos).toEqual([]);
  });
});

describe('guardarCelda', () => {
  const conA1 = async () => {
    const x = armar();
    await x.pedir('ana', { accion: 'agregar', itemCode: 'A1' });
    return x;
  };
  it('guarda, no repite y el cero borra el mes', async () => {
    const { estado, pedir } = await conA1();
    const r = await pedir('ana', {
      accion: 'guardarCelda',
      itemCode: 'A1',
      mes: '2027-09',
      cantidad: 30,
    });
    expect(r).toMatchObject({ ok: true, actualizadoAt: AHORA });
    expect(estado.plan_demanda.VENDEDOR_UNO__A1.meses).toEqual({ '2027-09': 30 });
    expect(cambios(estado).at(-1)).toMatchObject({
      antes: 0,
      despues: 30,
      mes: '2027-09',
      origen: 'vendedor',
      tipo: 'celda',
      uid: 'ana',
      rol: 'vendedor',
    });
    const n = cambios(estado).length;
    expect(
      await pedir('ana', { accion: 'guardarCelda', itemCode: 'A1', mes: '2027-09', cantidad: 30 })
    ).toEqual({ ok: true, sinCambios: true });
    expect(cambios(estado)).toHaveLength(n);
    await pedir('ana', { accion: 'guardarCelda', itemCode: 'A1', mes: '2027-09', cantidad: 0 });
    expect(estado.plan_demanda.VENDEDOR_UNO__A1.meses).toEqual({});
    expect(cambios(estado).at(-1)).toMatchObject({ antes: 30, despues: 0 });
  });
  it('rechaza mes en curso, fuera del horizonte, mal escrito y cantidades raras', async () => {
    const { pedir } = await conA1();
    const malos = [
      ['2026-12', 1],
      ['2028-01', 1],
      ['2026-13', 1],
      ['2027-09', -1],
      ['2027-09', 1.5],
      ['2027-09', 100000],
      ['2027-09', '7'],
    ];
    for (const [mes, cantidad] of malos)
      await expect(
        pedir('ana', { accion: 'guardarCelda', itemCode: 'A1', mes, cantidad })
      ).rejects.toMatchObject({ code: 'invalid-argument' });
  });
  it('sobre un artículo que no está en el plan', async () => {
    await expect(
      armar().pedir('ana', { accion: 'guardarCelda', itemCode: 'B2', mes: '2027-09', cantidad: 1 })
    ).rejects.toMatchObject({ code: 'not-found' });
  });
  it('en pausa no se escribe, pero se puede ver', async () => {
    const { pedir } = armar({ config: { pausado: true } });
    await expect(pedir('ana', { accion: 'agregar', itemCode: 'A1' })).rejects.toMatchObject({
      code: 'permission-denied',
    });
    await expect(pedir('ana', { accion: 'mio' })).resolves.toMatchObject({ articulos: [] });
  });
});

describe('internos y gerente', () => {
  it('un interno escribe en su propia clave aunque mande la de su pareja', async () => {
    const { estado, pedir } = armar();
    await pedir('iris', { accion: 'agregar', itemCode: 'A1', vendorKey: 'VENDEDOR_UNO' });
    await pedir('iris', {
      accion: 'guardarCelda',
      itemCode: 'A1',
      mes: '2027-09',
      cantidad: 5,
      vendorKey: 'VENDEDOR_UNO',
    });
    expect(estado.plan_demanda.VENDEDOR_DOS__A1.meses).toEqual({ '2027-09': 5 });
    expect(estado.plan_demanda.VENDEDOR_UNO__A1).toBeUndefined();
    const r = await pedir('iris', { accion: 'mio', vendorKey: 'VENDEDOR_UNO' });
    expect(r.vendorKey).toBe('VENDEDOR_DOS');
  });
  it('el gerente ve el plan de un vendedor y no puede editar', async () => {
    const { pedir } = armar();
    await pedir('ana', { accion: 'agregar', itemCode: 'A1' });
    const r = await pedir('jefe', { accion: 'mio', vendorKey: 'VENDEDOR_UNO' });
    expect(r).toMatchObject({ vendorKey: 'VENDEDOR_UNO', puedeEditar: false });
    expect(r.vendedores).toContain('VENDEDOR_UNO');
    expect(r.articulos.map((/** @type {any} */ a) => a.itemCode)).toEqual(['A1']);
    await expect(
      pedir('jefe', { accion: 'guardarCelda', itemCode: 'A1', mes: '2027-09', cantidad: 1 })
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });
});

describe('mio', () => {
  it('devuelve meses, referencia y stock', async () => {
    const { pedir } = armar({
      extra: {
        plan_demanda_referencia: {
          VENDEDOR_UNO__A1: { porMes: { '2026-09': 4 } },
          _stock: { porSku: { A1: 18 }, calculadoAt: 123 },
        },
      },
    });
    await pedir('ana', { accion: 'agregar', itemCode: 'B2' });
    await pedir('ana', { accion: 'agregar', itemCode: 'A1' });
    const r = await pedir('ana', { accion: 'mio' });
    expect(r.hoy).toBe('2026-12-20');
    expect(r.meses[0]).toBe('2027-01');
    expect(r.meses).toHaveLength(12);
    expect(r.puedeEditar).toBe(true);
    expect(r.referenciaAl).toBe(123);
    expect(r.articulos.map((/** @type {any} */ a) => a.itemCode)).toEqual(['B2', 'A1']);
    const a1 = r.articulos.find((/** @type {any} */ a) => a.itemCode === 'A1');
    expect(a1).toMatchObject({ referencia: { '2026-09': 4 }, stockLibre: 18 });
    const b2 = r.articulos.find((/** @type {any} */ a) => a.itemCode === 'B2');
    expect(b2.stockLibre).toBeNull();
  });
  it('sin datos de stock, libre es null', async () => {
    const { pedir } = armar();
    await pedir('ana', { accion: 'agregar', itemCode: 'A1' });
    const r = await pedir('ana', { accion: 'mio' });
    expect(r.articulos[0].stockLibre).toBeNull();
    expect(r.referenciaAl).toBeNull();
  });
});

describe('dueño del documento', () => {
  it('rechaza códigos que empiezan o terminan con guion bajo o tienen dos seguidos', async () => {
    for (const itemCode of ['_X', 'X_', 'A__B'])
      await expect(armar().pedir('ana', { accion: 'agregar', itemCode })).rejects.toMatchObject({
        code: 'invalid-argument',
      });
  });
  it('no toca un documento de otra clave aunque el id coincida', async () => {
    const { estado, pedir } = armar({
      extra: {
        plan_demanda: {
          VENDEDOR_UNO__A1: {
            vendorKey: 'OTRA',
            itemCode: 'A1',
            meses: { '2027-09': 4 },
            activo: true,
          },
        },
      },
    });
    await expect(
      pedir('ana', { accion: 'guardarCelda', itemCode: 'A1', mes: '2027-09', cantidad: 1 })
    ).rejects.toMatchObject({ code: 'not-found' });
    await expect(pedir('ana', { accion: 'quitar', itemCode: 'A1' })).rejects.toMatchObject({
      code: 'not-found',
    });
    expect(estado.plan_demanda.VENDEDOR_UNO__A1.meses).toEqual({ '2027-09': 4 });
  });
});

describe('plazos de llegada', () => {
  const plazoDe = (/** @type {any} */ estado, /** @type {string} */ c) =>
    estado.plan_demanda_articulos?.[c]?.plazoMeses;
  const filasPlazo = (/** @type {any} */ estado) =>
    cambios(estado).filter((/** @type {any} */ c) => c.tipo === 'plazo');
  it('un vendedor no toca plazos', async () => {
    const { pedir } = armar();
    for (const data of [
      { accion: 'plazos' },
      { accion: 'guardarPlazo', itemCode: 'A1', plazoMeses: 3 },
      { accion: 'plazoFamilia', fam: 'REELES', plazoMeses: 3 },
    ])
      await expect(pedir('ana', data)).rejects.toMatchObject({ code: 'permission-denied' });
  });
  it('el gerente guarda, no repite y borra el plazo, con historial', async () => {
    const { estado, pedir } = armar();
    expect(
      await pedir('jefe', { accion: 'guardarPlazo', itemCode: 'a1', plazoMeses: 4 })
    ).toMatchObject({
      ok: true,
    });
    expect(estado.plan_demanda_articulos.A1).toMatchObject({
      itemCode: 'A1',
      plazoMeses: 4,
      plazoActualizadoPor: 'jefe',
      plazoActualizadoAt: AHORA,
    });
    expect(filasPlazo(estado)).toEqual([
      expect.objectContaining({
        tipo: 'plazo',
        itemCode: 'A1',
        antes: null,
        despues: 4,
        mes: null,
        vendorKey: null,
        uid: 'jefe',
      }),
    ]);
    expect(await pedir('jefe', { accion: 'guardarPlazo', itemCode: 'A1', plazoMeses: 4 })).toEqual({
      ok: true,
      sinCambios: true,
    });
    await pedir('jefe', { accion: 'guardarPlazo', itemCode: 'A1', plazoMeses: null });
    expect(plazoDe(estado, 'A1')).toBeNull();
    expect(filasPlazo(estado)).toHaveLength(2);
  });
  it('rechaza plazos raros y artículos fuera del catálogo', async () => {
    const { pedir } = armar();
    for (const plazoMeses of [0, 25, 2.5, '3'])
      await expect(
        pedir('jefe', { accion: 'guardarPlazo', itemCode: 'A1', plazoMeses })
      ).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(
      pedir('jefe', { accion: 'guardarPlazo', itemCode: 'Z9', plazoMeses: 3 })
    ).rejects.toMatchObject({ code: 'not-found' });
  });
  it('plazo para toda una familia', async () => {
    const { estado, pedir } = armar({
      extra: { plan_demanda_articulos: { C3: { itemCode: 'C3', plazoMeses: 3 } } },
    });
    expect(await pedir('jefe', { accion: 'plazoFamilia', fam: 'REELES', plazoMeses: 3 })).toEqual({
      ok: true,
      cambiados: 1,
    });
    expect(plazoDe(estado, 'A1')).toBe(3);
    expect(plazoDe(estado, 'B2')).toBeUndefined();
    expect(filasPlazo(estado)).toHaveLength(1);
    await expect(
      pedir('jefe', { accion: 'plazoFamilia', fam: 'NO EXISTE', plazoMeses: 3 })
    ).rejects.toMatchObject({ code: 'not-found' });
    expect(filasPlazo(estado)).toHaveLength(1);
  });
  it('lista de plazos con sugerido y cuántos planes lo tienen', async () => {
    const { pedir } = armar({
      extra: {
        plan_demanda_articulos: {
          A1: { itemCode: 'A1', plazoSugerido: 3 },
          C3: { itemCode: 'C3', plazoMeses: 2 },
        },
      },
    });
    await pedir('ana', { accion: 'agregar', itemCode: 'A1' });
    await pedir('iris', { accion: 'agregar', itemCode: 'A1' });
    const r = await pedir('jefe', { accion: 'plazos' });
    expect(r.familias).toEqual([
      { fam: 'CAÑAS', n: 1 },
      { fam: 'REELES', n: 2 },
    ]);
    expect(r.articulos).toEqual([
      {
        itemCode: 'C3',
        desc: 'Reel tres',
        fam: 'REELES',
        plazoMeses: 2,
        plazoSugerido: null,
        enPlanes: 0,
      },
      {
        itemCode: 'A1',
        desc: 'Reel uno',
        fam: 'REELES',
        plazoMeses: null,
        plazoSugerido: 3,
        enPlanes: 2,
      },
    ]);
  });
  it('mio trae el plazo de cada artículo', async () => {
    const { pedir } = armar({
      extra: { plan_demanda_articulos: { A1: { itemCode: 'A1', plazoMeses: 4 } } },
    });
    await pedir('ana', { accion: 'agregar', itemCode: 'A1' });
    await pedir('ana', { accion: 'agregar', itemCode: 'B2' });
    const r = await pedir('ana', { accion: 'mio' });
    expect(r.articulos.map((/** @type {any} */ a) => [a.itemCode, a.plazoMeses])).toEqual([
      ['B2', null],
      ['A1', 4],
    ]);
  });
});
