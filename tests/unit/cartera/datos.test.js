import { beforeEach, describe, expect, it, vi } from 'vitest';
import { datosApi, datosFirestore } from '../../../src/react/cartera/datos';

const AHORA = new Date('2026-12-26T15:00:00Z');
const foto = (dia = '2026-12-26', hora = '07:00:12') => ({
  snapshotDate: dia,
  snapshotAt: `${dia}T${hora}.000Z`,
  counts: { total: 0 },
  clientes: [],
});

/** Firestore de mentira: `local` es la copia del navegador; cuenta lo que va al servidor. */
function base({ servidor = {}, local = {}, error, fromCache = false } = {}) {
  const pedidos = [];
  const doc = (id, d) => ({ id, exists: Boolean(d), data: () => d, metadata: { fromCache } });
  return {
    pedidos,
    db: {
      collection: () => ({
        get: async () => {
          pedidos.push('todas');
          if (error) throw error;
          return {
            docs: Object.entries(servidor).map(([id, d]) => doc(id, d)),
            metadata: { fromCache },
          };
        },
        doc: (id) => ({
          get: async (o) => {
            if (o?.source === 'cache') {
              if (!local[id]) throw new Error('sin copia');
              return doc(id, local[id]);
            }
            pedidos.push(id);
            if (error) throw error;
            return doc(id, servidor[id]);
          },
        }),
      }),
    },
  };
}
let guardado;
beforeEach(() => {
  guardado = {};
  vi.stubGlobal('localStorage', {
    getItem: (k) => guardado[k] ?? null,
    setItem: (k, v) => {
      guardado[k] = v;
    },
  });
});
/** Lo que quedó anotado de una visita anterior de `uid`. */
const yaPidio = (uid, ...vendedores) => {
  guardado.cartera_pedidas = JSON.stringify({ uid, foto: '2026-12-26', vendedores });
};
const crear = (b, extra) => datosFirestore(b.db, { uid: 'u1', ahora: () => AHORA, ...extra });

describe('datos desde Firestore', () => {
  it('la copia local solo se usa si la pidió este usuario', async () => {
    yaPidio('otro', 'PACHI');
    const b = base({ local: { PACHI: foto() }, servidor: { PACHI: foto() } });
    await crear(b).leer('PACHI');
    expect(b.pedidos).toEqual(['PACHI']);
    // En la visita siguiente ya es suya.
    await crear(b).leer('PACHI');
    expect(b.pedidos).toEqual(['PACHI']);
    // Lo leído de a una no se confunde con la lista completa.
    await crear(b).vendedores();
    expect(b.pedidos).toEqual(['PACHI', 'todas']);
  });

  it('sin permiso, la copia de otro usuario no se muestra', async () => {
    yaPidio('otro', 'PACHI');
    const error = Object.assign(new Error('x'), { code: 'permission-denied' });
    const b = base({ local: { PACHI: foto() }, error });
    await expect(crear(b).leer('PACHI')).rejects.toBe(error);
  });

  it('con la foto de hoy guardada no va al servidor', async () => {
    yaPidio('u1', 'PACHI');
    const b = base({ local: { PACHI: foto() } });
    expect(await crear(b).leer('PACHI')).toEqual(foto());
    expect(b.pedidos).toEqual([]);
  });

  it('con una foto vieja o anterior al corte, la pide una sola vez', async () => {
    yaPidio('u1', 'PACHI');
    const b = base({ local: { PACHI: foto('2026-12-25') }, servidor: { PACHI: foto() } });
    const datos = crear(b);
    expect((await datos.leer('PACHI')).snapshotDate).toBe('2026-12-26');
    await datos.leer('PACHI');
    expect(b.pedidos).toEqual(['PACHI']);

    const c = base({
      local: { PACHI: foto() },
      servidor: { PACHI: foto('2026-12-26', '14:00:00') },
    });
    const d = await crear(c, { minima: () => '2026-12-26T13:00:00Z' }).leer('PACHI');
    expect(d.snapshotAt).toContain('14:00');
  });

  it('si la foto se rehace con la pantalla abierta, vuelve a pedirla una vez', async () => {
    let minima;
    const b = base({ servidor: { PACHI: foto() } });
    const datos = crear(b, { minima: () => minima });
    await datos.leer('PACHI');
    minima = '2026-12-26T14:00:00Z';
    await datos.leer('PACHI');
    await datos.leer('PACHI');
    expect(b.pedidos).toEqual(['PACHI', 'PACHI']);
  });

  it('si el servidor todavía tiene la de ayer, la muestra y no insiste', async () => {
    const b = base({ servidor: { PACHI: foto('2026-12-25') } });
    const datos = crear(b);
    expect((await datos.leer('PACHI')).snapshotDate).toBe('2026-12-25');
    await datos.leer('PACHI');
    expect(b.pedidos).toEqual(['PACHI']);
  });

  it('con la app abierta de un día para el otro, pide la foto nueva', async () => {
    let ahora = AHORA;
    const b = base({ servidor: { PACHI: foto() } });
    const datos = crear(b, { ahora: () => ahora });
    await datos.leer('PACHI');
    ahora = new Date('2026-12-27T07:00:01Z');
    await datos.leer('PACHI');
    expect(b.pedidos).toEqual(['PACHI', 'PACHI']);
  });

  it('sin cartera devuelve null; sin permiso, rechaza y no muestra nada guardado de otro', async () => {
    expect(await crear(base()).leer('PACHI')).toBeNull();
    const error = Object.assign(new Error('x'), { code: 'permission-denied' });
    await expect(crear(base({ error })).leer('PACHI')).rejects.toBe(error);
  });

  it('la lista: una carga sirve para todas las carteras y se guarda por usuario y día', async () => {
    const servidor = { PACHI: foto(), JONATHAN: foto(), 'NO ELEGIBLE': foto() };
    const b = base({ servidor });
    const datos = crear(b);
    expect(await Promise.all([datos.vendedores(), datos.vendedores()])).toEqual([
      ['JONATHAN', 'PACHI'],
      ['JONATHAN', 'PACHI'],
    ]);
    await datos.leer('PACHI');
    expect(b.pedidos).toEqual(['todas']);
    expect(guardado.cartera_pedidas).not.toMatch(/clientes|ELEGIBLE/);

    const otraVisita = base({ servidor });
    expect(await crear(otraVisita).vendedores()).toEqual(['JONATHAN', 'PACHI']);
    expect(otraVisita.pedidos).toEqual([]);
    await crear(otraVisita, { uid: 'u2' }).vendedores();
    expect(otraVisita.pedidos).toEqual(['todas']);
  });

  it('una lista vacía, atrasada o dañada no se guarda ni se usa', async () => {
    for (const servidor of [{}, { PACHI: foto('2026-12-25') }]) {
      await crear(base({ servidor })).vendedores();
      expect(guardado.cartera_pedidas).toBeUndefined();
    }
    await crear(base({ servidor: { PACHI: foto() }, fromCache: true })).vendedores();
    expect(guardado.cartera_pedidas).toBeUndefined();
    guardado.cartera_pedidas = '{mal';
    const b = base({ servidor: { PACHI: foto() } });
    expect(await crear(b).vendedores()).toEqual(['PACHI']);
  });
});

describe('datos desde la API', () => {
  const responder = (estado, cuerpo) => {
    const f = vi.fn(async () => new Response(JSON.stringify(cuerpo), { status: estado }));
    vi.stubGlobal('fetch', f);
    return f;
  };
  const api = () => datosApi('https://api.test', async () => 'tok', { ahora: () => AHORA });

  it('manda la sesión, codifica el nombre y no repite el pedido', async () => {
    const f = responder(200, foto());
    const datos = api();
    await datos.leer('GONZALO DE LA ROSA');
    await datos.leer('GONZALO DE LA ROSA');
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith('https://api.test/v1/cartera/GONZALO%20DE%20LA%20ROSA', {
      headers: { Authorization: 'Bearer tok' },
    });
  });

  it('distingue sin cartera de una falla, y la falla no lleva el nombre', async () => {
    responder(404, { error: 'no_existe' });
    expect(await api().leer('PACHI')).toBeNull();
    responder(404, { error: 'apagada' });
    await expect(api().leer('PACHI')).rejects.toMatchObject({ code: 'api-404', message: 'api' });
    responder(403, { error: 'sin_permiso' });
    await expect(api().leer('PACHI')).rejects.toMatchObject({ code: 'api-403' });
  });
});
