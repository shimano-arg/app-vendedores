// @ts-nocheck
import { describe, expect, it } from 'vitest';
import {
  aprobarCelular,
  codigoCorto,
  estadosDeAdmins,
  miEstado,
  reiniciarCelular,
} from '../../functions/core/admin-2fa-core.js';

const totp = (uid) => ({ uid, factorId: 'totp', displayName: 'celu' });
const conCodigo = (f) => ({
  firebase: { sign_in_second_factor: 'totp', second_factor_identifier: f },
});

/** ana ya está aprobada (F-ana); beto activó (F1) y espera; vera es vendedora. */
function mundo({ factores = {}, docs = {}, falla } = {}) {
  const pasos = [];
  const datos = {
    'roles/ana': { role: 'admin' },
    'roles/beto': { role: 'admin' },
    'roles/vera': { role: 'vendedor' },
    'admin_2fa/ana': { factorId: 'F-ana' },
    ...docs,
  };
  const celus = { ana: [totp('F-ana')], beto: [totp('F1')], vera: [totp('F9')], ...factores };
  const registros = [];
  const db = {
    collection: (c) => ({
      doc: (id) => ({
        get: async () => ({
          exists: datos[`${c}/${id}`] !== undefined,
          data: () => datos[`${c}/${id}`],
        }),
        set: async (v) => {
          pasos.push(`set ${c}/${id}`);
          datos[`${c}/${id}`] = v;
        },
        delete: async () => {
          pasos.push(`delete ${c}/${id}`);
          delete datos[`${c}/${id}`];
        },
      }),
      where: (campo, _op, valor) => ({
        get: async () => ({
          docs: Object.keys(datos)
            .filter((k) => k.startsWith(`${c}/`) && datos[k][campo] === valor)
            .map((k) => ({ id: k.split('/')[1], data: () => datos[k] })),
        }),
      }),
      add: async (x) => registros.push(x),
    }),
  };
  const authAdmin = {
    getUser: async (uid) => ({ uid, multiFactor: { enrolledFactors: celus[uid] } }),
    updateUser: async (uid, cambio) => {
      pasos.push(`quitar ${uid}`);
      if (falla === 'quitar') throw new Error('sin conexión');
      expect(cambio).toEqual({ multiFactor: { enrolledFactors: null } });
      celus[uid] = [];
    },
    revokeRefreshTokens: async (uid) => pasos.push(`cerrar ${uid}`),
  };
  return { deps: { db, authAdmin, ahora: () => 'AHORA' }, datos, pasos, registros };
}
const ANA = { uid: 'ana', token: conCodigo('F-ana') };
const BUENO = codigoCorto('beto', 'F1');

describe('código corto', () => {
  it('sale del usuario y del celular exacto', () => {
    expect(codigoCorto('u1', 'F1')).toBe('301270');
    expect(codigoCorto('ana', 'F2')).toBe('278390');
    expect(codigoCorto('u1', 'F2')).not.toBe(codigoCorto('u1', 'F1'));
  });
});

describe('aprobar un celular', () => {
  const aprobar = (m, x = {}, quien = ANA) =>
    aprobarCelular(m.deps, { auth: quien, targetUid: 'beto', codigo: BUENO, ...x });

  it('guarda el celular exacto, quién lo aprobó y cuándo', async () => {
    const m = mundo();
    expect(await aprobar(m)).toEqual({ ok: true });
    expect(m.datos['admin_2fa/beto']).toEqual({
      factorId: 'F1',
      aprobadoPor: 'ana',
      aprobadoEn: 'AHORA',
    });
    expect(m.registros).toEqual([
      expect.objectContaining({ type: 'admin_2fa', op: 'aprobar', uid: 'ana', targetUid: 'beto' }),
    ]);
    expect(JSON.stringify(m.registros)).not.toContain(BUENO);
  });

  it('acepta el código con espacios', async () => {
    const m = mundo();
    await aprobar(m, { codigo: ` ${BUENO.slice(0, 3)} ${BUENO.slice(3)} ` });
    expect(m.datos['admin_2fa/beto'].factorId).toBe('F1');
  });

  it('nadie se aprueba a sí mismo', async () => {
    const m = mundo();
    await expect(
      aprobar(m, { targetUid: 'ana', codigo: codigoCorto('ana', 'F-ana') })
    ).rejects.toMatchObject({ code: 'permission-denied' });
    expect(m.pasos).toEqual([]);
  });

  it('quien aprueba necesita su propio celular aprobado, aunque todavía no se exija', async () => {
    for (const quien of [
      { uid: 'ana', token: {} },
      { uid: 'ana', token: conCodigo('OTRO') },
      { uid: 'vera', token: conCodigo('F9') },
    ]) {
      const m = mundo();
      await expect(aprobar(m, {}, quien)).rejects.toMatchObject({ code: 'permission-denied' });
      expect(m.pasos).toEqual([]);
    }
  });

  it('el código tiene que ser el del celular actual', async () => {
    for (const codigo of ['000000', codigoCorto('beto', 'VIEJO'), '', undefined, 123456]) {
      const m = mundo();
      await expect(aprobar(m, { codigo })).rejects.toMatchObject({ code: 'invalid-argument' });
      expect(m.pasos).toEqual([]);
    }
  });

  it('exige un solo celular, y de los que dan códigos', async () => {
    for (const beto of [
      [],
      undefined,
      [totp('F1'), totp('F2')],
      [{ uid: 'F1', factorId: 'phone' }],
    ]) {
      const m = mundo({ factores: { beto } });
      await expect(aprobar(m)).rejects.toMatchObject({ code: 'failed-precondition' });
      expect(m.pasos).toEqual([]);
    }
  });

  it('solo se aprueba a administradores', async () => {
    const m = mundo();
    await expect(
      aprobar(m, { targetUid: 'vera', codigo: codigoCorto('vera', 'F9') })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(m.pasos).toEqual([]);
  });
});

describe('reiniciar un celular', () => {
  const docs = { 'admin_2fa/beto': { factorId: 'F1' } };

  it('primero le saca la aprobación, después el celular y al final cierra sus sesiones', async () => {
    const m = mundo({ docs });
    expect(await reiniciarCelular(m.deps, { auth: ANA, targetUid: 'beto' })).toEqual({ ok: true });
    expect(m.pasos).toEqual(['delete admin_2fa/beto', 'quitar beto', 'cerrar beto']);
    expect(m.registros[0]).toMatchObject({ op: 'reiniciar', uid: 'ana', targetUid: 'beto' });
  });

  it('si falla a mitad, la aprobación ya no está', async () => {
    const m = mundo({ docs, falla: 'quitar' });
    await expect(reiniciarCelular(m.deps, { auth: ANA, targetUid: 'beto' })).rejects.toThrow();
    expect(m.datos['admin_2fa/beto']).toBeUndefined();
  });

  it('nadie se reinicia a sí mismo, ni reinicia sin su celular aprobado', async () => {
    const m = mundo({ docs });
    for (const x of [
      { auth: ANA, targetUid: 'ana' },
      { auth: { uid: 'ana', token: {} }, targetUid: 'beto' },
      { auth: { uid: 'vera', token: {} }, targetUid: 'beto' },
    ]) {
      await expect(reiniciarCelular(m.deps, x)).rejects.toMatchObject({
        code: 'permission-denied',
      });
    }
    expect(m.pasos).toEqual([]);
  });

  it('no toca a quien no es administrador', async () => {
    const m = mundo();
    await expect(reiniciarCelular(m.deps, { auth: ANA, targetUid: 'vera' })).rejects.toMatchObject({
      code: 'failed-precondition',
    });
    expect(m.pasos).toEqual([]);
  });
});

describe('estado', () => {
  it('cada uno ve el suyo, y el código solo desde la sesión de ese celular', async () => {
    const m = mundo({ factores: { beto: [] } });
    expect(await miEstado(m.deps, { auth: { uid: 'beto', token: {} } })).toEqual({
      estado: 'falta',
    });
    const n = mundo();
    expect(await miEstado(n.deps, { auth: { uid: 'beto', token: {} } })).toEqual({
      estado: 'falta_aprobar',
    });
    expect(await miEstado(n.deps, { auth: { uid: 'beto', token: conCodigo('F1') } })).toEqual({
      estado: 'falta_aprobar',
      codigo: BUENO,
    });
    expect(await miEstado(n.deps, { auth: ANA })).toEqual({ estado: 'aprobado' });
  });

  it('cambiar de celular después de la aprobación vuelve a pedirla', async () => {
    const m = mundo({ factores: { ana: [totp('NUEVO')] } });
    expect((await miEstado(m.deps, { auth: { uid: 'ana', token: {} } })).estado).toBe(
      'falta_aprobar'
    );
  });

  it('quien no es administrador no tiene estado', async () => {
    await expect(
      miEstado(mundo().deps, { auth: { uid: 'vera', token: {} } })
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('el Panel ve a todos los administradores y a nadie más', async () => {
    const m = mundo();
    expect(await estadosDeAdmins(m.deps, { auth: { uid: 'beto', token: {} } })).toEqual({
      ana: 'aprobado',
      beto: 'falta_aprobar',
    });
    // Un rol que quedó sin cuenta no puede dejar al Panel sin los demás.
    const sinCuenta = mundo({ docs: { 'roles/caro': { role: 'admin' } } });
    const { getUser } = sinCuenta.deps.authAdmin;
    sinCuenta.deps.authAdmin.getUser = async (uid) => {
      if (uid === 'caro') throw Object.assign(new Error('x'), { code: 'auth/user-not-found' });
      return getUser(uid);
    };
    expect(await estadosDeAdmins(sinCuenta.deps, { auth: { uid: 'beto', token: {} } })).toEqual({
      ana: 'aprobado',
      beto: 'falta_aprobar',
    });
    await expect(
      estadosDeAdmins(m.deps, { auth: { uid: 'vera', token: {} } })
    ).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(
      estadosDeAdmins({ ...m.deps, exigir2fa: true }, { auth: { uid: 'beto', token: {} } })
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });
});
