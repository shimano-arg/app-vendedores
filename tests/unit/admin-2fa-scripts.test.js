// @ts-nocheck
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { codigoCorto } from '../../functions/core/admin-2fa-core.js';
import { rolEfectivo } from '../../functions/core/rol-efectivo.js';

const require = createRequire(import.meta.url);
const { controlar } = require('../../scripts/admin-2fa/control-previo.cjs');
const { emergencia, leerPedido } = require('../../scripts/admin-2fa/emergencia.cjs');

const totp = (uid) => ({ uid, factorId: 'totp' });
function mundo({ docs = {}, celus = {} } = {}) {
  const datos = {
    'roles/ana': { role: 'admin' },
    'roles/beto': { role: 'admin' },
    'roles/gema': { role: 'gerente' },
    'roles/vera': { role: 'vendedor' },
    'admin_2fa/ana': { factorId: 'FA' },
    'admin_2fa/beto': { factorId: 'FB' },
    ...docs,
  };
  const celulares = { ana: [totp('FA')], beto: [totp('FB')], gema: [], vera: [], ...celus };
  const escrituras = [];
  const ids = (c) =>
    Object.keys(datos)
      .filter((k) => k.startsWith(`${c}/`) && datos[k])
      .map((k) => ({ id: k.split('/')[1], data: () => datos[k] }));
  const db = {
    collection: (c) => ({
      get: async () => ({ docs: ids(c) }),
      add: async (x) => escrituras.push(['add', c, x]),
      doc: (id) => ({
        get: async () => ({ exists: !!datos[`${c}/${id}`], data: () => datos[`${c}/${id}`] }),
        set: async (v) => {
          escrituras.push(['set', `${c}/${id}`]);
          datos[`${c}/${id}`] = v;
        },
        delete: async () => {
          escrituras.push(['delete', `${c}/${id}`]);
          delete datos[`${c}/${id}`];
        },
      }),
    }),
  };
  const authAdmin = {
    getUser: async (uid) => {
      if (!celulares[uid]) throw Object.assign(new Error('x'), { code: 'auth/user-not-found' });
      return { uid, multiFactor: { enrolledFactors: celulares[uid] } };
    },
    updateUser: async (uid) => {
      escrituras.push(['quitar', uid]);
      celulares[uid] = [];
    },
    revokeRefreshTokens: async (uid) => escrituras.push(['cerrar', uid]),
  };
  return { deps: { db, authAdmin }, datos, escrituras };
}
const PERSONAS = { ana: 'Ana', beto: 'Beto', gema: 'Gema' };
const frenos = async (m, personas = PERSONAS) => (await controlar(m.deps, personas)).frenos;

describe('control previo', () => {
  it('con todo en orden no frena, lista administradores y gerentes, y no escribe', async () => {
    const m = mundo();
    const r = await controlar(m.deps, PERSONAS);
    expect(r.frenos).toEqual([]);
    expect(r.cuentas).toEqual([
      { uid: 'ana', rol: 'admin', persona: 'Ana', estado: 'aprobado' },
      { uid: 'beto', rol: 'admin', persona: 'Beto', estado: 'aprobado' },
      { uid: 'gema', rol: 'gerente', persona: 'Gema', estado: 'falta' },
    ]);
    expect(m.escrituras).toEqual([]);
  });

  it('frena si un administrador no activó su celular', async () => {
    const m = mundo({
      docs: { 'roles/caro': { role: 'admin' }, 'admin_2fa/caro': undefined },
      celus: { caro: [] },
    });
    expect(await frenos(m, { ...PERSONAS, caro: 'Caro' })).toEqual(['caro: falta activar']);
  });

  it('frena si falta aprobarlo', async () => {
    const m = mundo({ docs: { 'roles/caro': { role: 'admin' } }, celus: { caro: [totp('FC')] } });
    expect(await frenos(m, { ...PERSONAS, caro: 'Caro' })).toEqual(['caro: falta aprobar']);
  });

  it('frena si lo aprobado no es el celular actual', async () => {
    const m = mundo({
      docs: { 'roles/caro': { role: 'admin' }, 'admin_2fa/caro': { factorId: 'VIEJO' } },
      celus: { caro: [totp('FC')] },
    });
    expect(await frenos(m, { ...PERSONAS, caro: 'Caro' })).toEqual([
      'caro: el celular aprobado no es el actual',
    ]);
  });

  it('frena si hay un administrador o gerente que no figura en el archivo', async () => {
    expect(await frenos(mundo(), { ana: 'Ana', beto: 'Beto' })).toEqual([
      'gema (gerente): no figura en el archivo de personas',
    ]);
  });

  it('dos cuentas de la misma persona no alcanzan', async () => {
    expect(await frenos(mundo(), { ...PERSONAS, beto: ' ana ' })).toEqual([
      'hay 1 persona aprobada y tienen que ser 2 o más',
    ]);
  });

  it('reconoce un rol escrito con mayúsculas o espacios', async () => {
    const m = mundo({ docs: { 'roles/caro': { role: ' Admin ' } }, celus: { caro: [] } });
    expect(await frenos(m)).toContain('caro (admin): no figura en el archivo de personas');
  });

  it('frena si el rol quedó sin cuenta', async () => {
    const m = mundo({ docs: { 'roles/caro': { role: 'admin' } } });
    expect(await frenos(m, { ...PERSONAS, caro: 'Caro' })).toEqual(['caro: no tiene cuenta']);
  });

  it('deja de ser administrador y vuelve: vale con el mismo celular, no con otro', async () => {
    const entrar = (f) =>
      rolEfectivo({
        role: 'admin',
        token: { firebase: { sign_in_second_factor: 'totp', second_factor_identifier: f } },
        doc2fa: { factorId: 'FB' },
        exigir: true,
      });
    const m = mundo();
    m.datos['roles/beto'] = { role: 'vendedor' };
    m.datos['roles/beto'] = { role: 'admin' };
    expect(await frenos(m)).toEqual([]);
    expect(entrar('FB')).toBe('admin');
    const otro = mundo({ celus: { beto: [totp('OTRO')] } });
    expect(await frenos(otro)).toContain('beto: el celular aprobado no es el actual');
    expect(entrar('OTRO')).toBe(null);
  });
});

describe('emergencia', () => {
  const pedido = (...a) => leerPedido(['--uid', 'beto', ...a]);
  const nuevo = () => mundo({ docs: { 'admin_2fa/beto': undefined } });
  const BUENO = codigoCorto('beto', 'FB');

  it('pide una sola acción y los datos completos', () => {
    expect(pedido('--reiniciar')).toEqual({ uid: 'beto', accion: 'reiniciar', codigo: null });
    expect(pedido('--aprobar', '--codigo', '012345')).toEqual({
      uid: 'beto',
      accion: 'aprobar',
      codigo: '012345',
    });
    for (const mal of [
      [],
      ['--uid', 'beto'],
      ['--reiniciar'],
      ['--uid', '--reiniciar'],
      ['--uid', 'beto', '--aprobar'],
      ['--uid', 'beto', '--aprobar', '--reiniciar', '--codigo', '1'],
      ['--uid', 'beto', '--reiniciar', '--otra'],
    ]) {
      expect(() => leerPedido(mal)).toThrow(/Uso:/);
    }
  });

  it('sin --apply comprueba y no escribe', async () => {
    for (const p of [pedido('--reiniciar'), pedido('--aprobar', '--codigo', BUENO)]) {
      const m = nuevo();
      await emergencia(m.deps, p, { apply: false });
      expect(m.escrituras).toEqual([]);
    }
  });

  it('con --apply aprueba el celular del código y lo deja registrado', async () => {
    const m = nuevo();
    await emergencia(m.deps, pedido('--aprobar', '--codigo', BUENO), { apply: true });
    expect(m.datos['admin_2fa/beto']).toMatchObject({ factorId: 'FB', aprobadoPor: 'emergencia' });
    expect(m.escrituras.at(-1)[2]).toMatchObject({ op: 'aprobar', uid: 'emergencia' });
  });

  it('con --apply reinicia: borra la aprobación, quita el celular y cierra la sesión', async () => {
    const m = mundo();
    await emergencia(m.deps, pedido('--reiniciar'), { apply: true });
    expect(m.escrituras.slice(0, 3)).toEqual([
      ['delete', 'admin_2fa/beto'],
      ['quitar', 'beto'],
      ['cerrar', 'beto'],
    ]);
  });

  it('un código equivocado o alguien que no es administrador se rechaza, también al simular', async () => {
    const m = nuevo();
    for (const apply of [false, true]) {
      await expect(
        emergencia(m.deps, pedido('--aprobar', '--codigo', 'x'), { apply })
      ).rejects.toThrow(/no corresponde/);
      await expect(
        emergencia(m.deps, { uid: 'vera', accion: 'reiniciar', codigo: null }, { apply })
      ).rejects.toThrow(/no es administradora/);
    }
    expect(m.escrituras).toEqual([]);
  });
});

it('el control de proyecto acepta el proyecto de prueba real', () => {
  const { resolveTarget } = require('../../scripts/_lib/safe-target.cjs');
  const { projects } = JSON.parse(
    readFileSync(new URL('../../.firebaserc', import.meta.url), 'utf8')
  );
  const t = resolveTarget({ argv: ['--project', projects.staging] });
  expect(t.isProduction).toBe(false);
  expect(resolveTarget({ argv: ['--project', projects.default] }).isProduction).toBe(true);
});

it('los dos scripts pasan por el control de proyecto y no traen datos propios', () => {
  for (const f of ['emergencia', 'control-previo']) {
    const src = readFileSync(new URL(`../../scripts/admin-2fa/${f}.cjs`, import.meta.url), 'utf8');
    expect(src).toContain('guardOrExit(');
    expect(src).not.toMatch(/app-vendedores|@[a-z]+\.com/);
  }
});
