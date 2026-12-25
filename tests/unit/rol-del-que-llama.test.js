// @ts-nocheck
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  _resetRoleRejectionLogDedupe,
  authorizeCaller,
} from '../../functions/core/caller-role-gate.js';
import { movePedidoToWaitlistCore } from '../../functions/core/move-pedido-to-waitlist-core.js';
import { releaseAsigCore } from '../../functions/core/release-asig-core.js';
import {
  exigirRolDelQueLlama,
  leerRolDelQueLlama,
  MENSAJE_FALTA_2FA,
} from '../../functions/core/rol-efectivo.js';
import { unifyWaitlistsCore } from '../../functions/core/unify-waitlists-core.js';

const T = { firebase: { sign_in_second_factor: 'totp', second_factor_identifier: 'F1' } };

/** Base de mentira que anota qué documentos se leen. */
function base(docs, fallan = []) {
  const leidos = [];
  const registros = [];
  const db = {
    collection: (c) => ({
      doc: (id) => ({
        get: async () => {
          const k = `${c}/${id}`;
          leidos.push(k);
          if (fallan.includes(k)) throw new Error('sin conexión');
          return { exists: k in docs, data: () => docs[k] };
        },
      }),
      add: async (x) => registros.push(x),
    }),
  };
  return { db, leidos, registros };
}
const ADM = { 'roles/a': { role: 'admin', vendor: 'V' } };
const auth = (token = {}) => ({ uid: 'a', token });

describe('leerRolDelQueLlama', () => {
  it('un vendedor cuesta una sola lectura, aun con la exigencia', async () => {
    const b = base({ 'roles/a': { role: 'vendedor', vendor: 'V' } });
    const r = await leerRolDelQueLlama(b.db, auth(), { exigir: true });
    expect(r).toEqual({
      role: 'vendedor',
      data: { role: 'vendedor', vendor: 'V' },
      faltaCelular: false,
    });
    expect(b.leidos).toEqual(['roles/a']);
  });

  it('sin la exigencia, un admin queda como hoy y cuesta una lectura', async () => {
    const b = base(ADM);
    expect((await leerRolDelQueLlama(b.db, auth(), { exigir: false })).role).toBe('admin');
    expect((await leerRolDelQueLlama(b.db, auth())).role).toBe('admin');
    expect(b.leidos).toEqual(['roles/a', 'roles/a']);
  });

  it('con la exigencia, un admin con el celular aprobado conserva el rol', async () => {
    const b = base({ ...ADM, 'admin_2fa/a': { factorId: 'F1' } });
    const r = await leerRolDelQueLlama(b.db, auth(T), { exigir: true });
    expect(r.role).toBe('admin');
    expect(b.leidos).toEqual(['roles/a', 'admin_2fa/a']);
  });

  it('con la exigencia, un admin sin celular queda sin rol también en los datos', async () => {
    const r = await leerRolDelQueLlama(base(ADM).db, auth(T), { exigir: true });
    expect(r).toEqual({ role: null, data: { role: '', vendor: 'V' }, faltaCelular: true });
  });

  it('sin documento de rol no hay rol', async () => {
    const r = await leerRolDelQueLlama(base({}).db, auth(), { exigir: true });
    expect(r).toEqual({ role: null, data: null, faltaCelular: false });
  });

  it('si no puede leer el celular aprobado, falla y no concede', async () => {
    const b = base(ADM, ['admin_2fa/a']);
    await expect(leerRolDelQueLlama(b.db, auth(T), { exigir: true })).rejects.toThrow(
      'sin conexión'
    );
  });
});

describe('rechazo claro al admin sin celular aprobado', () => {
  const rechazo = { code: 'permission-denied', details: { errorCode: 'ADMIN_2FA_REQUIRED' } };

  it('exigirRolDelQueLlama rechaza al admin y deja pasar a los demás', async () => {
    await expect(
      exigirRolDelQueLlama(base(ADM).db, auth(), { exigir: true })
    ).rejects.toMatchObject({ ...rechazo, message: MENSAJE_FALTA_2FA });
    const b = base({ 'roles/a': { role: 'interno' } });
    expect((await exigirRolDelQueLlama(b.db, auth(), { exigir: true })).role).toBe('interno');
  });

  it('authorizeCaller lo rechaza y lo registra, aunque el uid tenga una excepción', async () => {
    _resetRoleRejectionLogDedupe();
    const b = base(ADM);
    const r = await authorizeCaller({
      fbDb: b.db,
      uid: 'a',
      via: 'x',
      token: {},
      exigir2fa: true,
      extraAllowedUids: ['a'],
    });
    expect(r).toMatchObject({
      ok: false,
      code: 'permission-denied',
      errorCode: 'ADMIN_2FA_REQUIRED',
      message: MENSAJE_FALTA_2FA,
    });
    expect(b.registros).toHaveLength(1);
    expect(b.registros[0]).toMatchObject({ errorCode: 'ADMIN_2FA_REQUIRED', userId: 'a' });
  });

  it('el mensaje dice qué hacer', () => {
    expect(MENSAJE_FALTA_2FA).toBe(
      'Para usar tu cuenta de administrador tenés que entrar con la doble verificación.'
    );
  });

  it('las órdenes no lo tratan como vendedor dueño', async () => {
    const deps = () => ({ fbDb: base(ADM).db, exigir2fa: true });
    await expect(
      releaseAsigCore(deps(), {
        auth: auth(),
        waitlistId: 'w',
        action: 'rechazo_cpst',
      })
    ).rejects.toThrow(MENSAJE_FALTA_2FA);
    await expect(movePedidoToWaitlistCore(deps(), { auth: auth(), pedidoId: 'p' })).rejects.toThrow(
      MENSAJE_FALTA_2FA
    );
    await expect(
      unifyWaitlistsCore(deps(), {
        auth: auth(),
        targetWaitlistId: 't',
        absorbedWaitlistIds: ['b'],
      })
    ).rejects.toThrow(MENSAJE_FALTA_2FA);
  });
});

describe('cobertura: el rol de quien llama se lee en un solo lugar', () => {
  const RAIZ = new URL('../../functions/', import.meta.url);
  const LECTURA =
    /collection\(\s*'roles'\s*\)\s*\.doc\(\s*((?:request\.|req\.)?auth\.uid|uid|callerUid)\s*\)\s*\.get|doc\(\s*(?:`roles\/\$\{\s*((?:request\.|req\.)?auth\.uid|uid|callerUid)\s*\}`|'roles\/'\s*\+\s*((?:request\.|req\.)?auth\.uid|uid|callerUid))\s*\)\s*\.get/g;
  // Archivo → cantidad permitida y por qué.
  const PERMITIDAS = {
    'index.js': 1, // vendedor del dueño de un pedido, en una tarea automática
    'core/rol-efectivo.js': 1, // el lugar único
    'core/auth-verify-login-core.js': 1, // todavía no hay sesión
    'core/interno-scope.js': 1, // roles de otras personas (parejas)
    'core/recomendados-enviar-core.js': 1, // solo el código de vendedor, no decide permisos
  };

  it('no hay lecturas directas nuevas', () => {
    const archivos = [
      'index.js',
      ...readdirSync(new URL('core/', RAIZ))
        .filter((f) => f.endsWith('.js'))
        .map((f) => `core/${f}`),
    ];
    const halladas = {};
    for (const f of archivos) {
      const n = [...readFileSync(new URL(f, RAIZ), 'utf8').matchAll(LECTURA)].length;
      if (n) halladas[f] = n;
    }
    expect(halladas).toEqual(PERMITIDAS);
  });

  it('las funciones que autorizan por email también pasan por el control', () => {
    const src = readFileSync(new URL('index.js', RAIZ), 'utf8');
    for (const llamada of [
      'await handleResendPlannerEmail(',
      'await handleTriggerRendicionesEmailManual(',
    ]) {
      const i = src.indexOf(llamada);
      const inicio = src.lastIndexOf('= onCall(', i);
      expect(src.slice(inicio, i)).toMatch(/await _rolDelQueLlama\(db, request\.auth\)/);
    }
  });
});
