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
          { code: 'A1', desc: 'Reel uno' },
          { code: 'B2', desc: 'Caña dos' },
        ],
      },
    },
    roles: ROLES,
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

describe('lista de vendedores para compras', () => {
  it('aparecen todos los que pueden cargar aunque no hayan cargado nada', async () => {
    const r = await armar().pedir('jefe', { accion: 'mio' });
    expect(r.vendedores).toEqual(['VENDEDOR_DOS', 'VENDEDOR_UNO']);
    expect(r.cargados).toEqual({ VENDEDOR_DOS: 0, VENDEDOR_UNO: 0 });
    expect(r.articulos).toEqual([]);
  });
  it('cuenta los artículos de cada uno y arranca por el primero que cargó', async () => {
    const { pedir } = armar();
    await pedir('ana', { accion: 'agregar', itemCode: 'A1' });
    await pedir('ana', { accion: 'agregar', itemCode: 'B2' });
    const r = await pedir('jefe', { accion: 'mio' });
    expect(r.cargados).toEqual({ VENDEDOR_DOS: 0, VENDEDOR_UNO: 2 });
    expect(r.vendorKey).toBe('VENDEDOR_UNO');
  });
  it('sin nadie habilitado la lista viene vacía', async () => {
    const { pedir, estado } = armar();
    estado.roles = { jefe: ROLES.jefe, visor: ROLES.visor };
    const r = await pedir('jefe', { accion: 'mio' });
    expect(r).toMatchObject({ vendedores: [], cargados: {}, vendorKey: '', articulos: [] });
  });
  it('un vendedor no recibe la lista', async () => {
    const r = await armar().pedir('ana', { accion: 'mio' });
    expect(r.vendedores).toBeUndefined();
    expect(r.cargados).toBeUndefined();
  });
});

describe('totales para Forecast', () => {
  const plan = {
    a: {
      vendorKey: 'VENDEDOR_UNO',
      itemCode: 'A1',
      activo: true,
      meses: { '2027-01': 10, '2027-07': 5, '2027-08': 90 },
    },
    b: {
      vendorKey: 'VENDEDOR_DOS',
      itemCode: 'A1',
      activo: true,
      meses: { '2026-12': 70, '2027-02': 3 },
    },
    c: { vendorKey: 'VENDEDOR_DOS', itemCode: 'B2', activo: false, meses: { '2027-01': 40 } },
    d: { vendorKey: 'VENDEDOR_UNO', itemCode: 'C3', activo: true, meses: {} },
  };
  it('suma lo de todos los vendedores en los próximos meses, sin lo que quitaron', async () => {
    const { pedir } = armar({ extra: { plan_demanda: plan } });
    const r = await pedir('jefe', { accion: 'totales', meses: 7 });
    expect(r.porSku).toEqual({ A1: 18 });
    expect(r.porMes).toEqual({ A1: { '2027-01': 10, '2027-02': 3, '2027-07': 5 } });
    expect([r.meses[0], r.meses.at(-1)]).toEqual(['2027-01', '2027-07']);
  });
  it('solo para compras: un vendedor no ve el total de los demás', async () => {
    const { pedir } = armar({ extra: { plan_demanda: plan } });
    await expect(pedir('ana', { accion: 'totales', meses: 7 })).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });
  it('rechaza una cantidad de meses inválida', async () => {
    for (const meses of [0, 25, 1.5, '7', undefined]) {
      await expect(armar().pedir('jefe', { accion: 'totales', meses })).rejects.toMatchObject({
        code: 'invalid-argument',
      });
    }
  });
});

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
