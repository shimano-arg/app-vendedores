// @ts-check
/**
 * Borrar una orden en espera deja registro: quién, cuándo y qué tenía.
 *
 * El borrado y el registro van en el mismo batch: o se hacen los dos o ninguno.
 * La función se toma de index.html, no se copia, para probar la real.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const HTML = readFileSync(fileURLToPath(new URL('../../../index.html', import.meta.url)), 'utf8');

/** @param {string} nombre */
function cuerpo(nombre) {
  const desde = HTML.indexOf(`window.${nombre} = async function`);
  expect(desde, `falta window.${nombre}`).toBeGreaterThan(-1);
  return HTML.slice(desde, HTML.indexOf('\n};', desde) + 3);
}

/** @param {{falla?: any, usuario?: any}} [op] */
function preparar({ falla = null, usuario = { uid: 'u1', email: 'correo-u1' } } = {}) {
  /** @type {any[]} */
  const pasos = [];
  const batch = {
    delete: (/** @type {any} */ ref) => pasos.push(['delete', ref.path]),
    set: (/** @type {any} */ ref, /** @type {any} */ data) => pasos.push(['set', ref.path, data]),
    commit: vi.fn(async () => {
      if (falla) throw falla;
    }),
  };
  const fbDb = {
    batch: () => batch,
    collection: (/** @type {string} */ c) => ({
      doc: (/** @type {string} */ id = 'nuevo') => ({ path: `${c}/${id}` }),
    }),
  };
  const firebase = { firestore: { FieldValue: { serverTimestamp: () => 'AHORA' } } };
  /** @type {any} */
  const window = {};
  new Function(
    'window',
    'fbDb',
    'firebase',
    'currentUser',
    'userRole',
    cuerpo('_borrarOrdenEspera')
  )(window, fbDb, firebase, usuario, 'vendor');
  return { borrar: window._borrarOrdenEspera, pasos, batch };
}

const ORDEN = {
  _id: 'w1',
  orderNumber: 77,
  clientName: 'PRUEBA',
  clientCardCode: 'C1',
  ownerEmail: 'correo-u2',
  items: [
    { code: 'SKU-A', qty: 2, desc: 'no se guarda' },
    { code: 'SKU-B', qty: 1 },
  ],
};

describe('_borrarOrdenEspera', () => {
  it('borra y registra en el mismo batch', async () => {
    const { borrar, pasos, batch } = preparar();
    await borrar(ORDEN, 'borrar_orden_espera');
    expect(batch.commit).toHaveBeenCalledTimes(1);
    expect(pasos).toEqual([
      ['delete', 'revision_waitlist/w1'],
      [
        'set',
        'operations_log/nuevo',
        {
          action: 'borrar_orden_espera',
          entityType: 'revision_waitlist/w1',
          entityName: 'PRUEBA',
          details: {
            orderNumber: '77',
            cardCode: 'C1',
            cargadaPor: 'correo-u2',
            productos: ['SKU-A x2', 'SKU-B x1'],
          },
          userUid: 'u1',
          userEmail: 'correo-u1',
          userRole: 'vendor',
          timestamp: 'AHORA',
        },
      ],
    ]);
  });

  it('suma los datos propios de cada caso', async () => {
    const { borrar, pasos } = preparar();
    await borrar(ORDEN, 'cpst_delete_solo_borrador', { unidadesReservadasSiguenVigentes: 3 });
    expect(pasos[1][2].details.unidadesReservadasSiguenVigentes).toBe(3);
  });

  it('una orden vieja sin datos no rompe ni manda undefined', async () => {
    const { borrar, pasos } = preparar();
    await borrar({ _id: 'w2' }, 'borrar_orden_espera');
    expect(pasos[1][2].details).toEqual({
      orderNumber: '',
      cardCode: '',
      cargadaPor: '',
      productos: [],
    });
  });

  it('si falla, el error llega a quien llamó', async () => {
    const falla = { code: 'permission-denied' };
    const { borrar } = preparar({ falla });
    await expect(borrar(ORDEN, 'borrar_orden_espera')).rejects.toEqual(falla);
  });

  it('sin sesión no borra', async () => {
    const { borrar, batch } = preparar({ usuario: null });
    await expect(borrar(ORDEN, 'borrar_orden_espera')).rejects.toThrow();
    expect(batch.commit).not.toHaveBeenCalled();
  });
});

describe('los borrados que elige una persona pasan por el registro', () => {
  it.each(['waitlistDeleteCurrent', '_wcardDeleteChoicePick', 'waitlistRemoveItem'])(
    '%s',
    (nombre) => {
      const codigo = cuerpo(nombre);
      expect(codigo).toContain('window._borrarOrdenEspera(');
      expect(codigo).not.toMatch(/collection\('revision_waitlist'\)\.doc\([^)]*\)\.delete\(/);
    }
  );
});
