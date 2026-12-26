// La API de Cartera y firestore.rules tienen que dar el mismo permiso. Se
// pregunta lo mismo a los dos, contra el emulador, para cada rol y cada cartera.

import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearManejador } from '../../functions/compilado/api.js';
import {
  authedDb,
  cleanupTestEnv,
  collection,
  doc,
  emulatorUnavailable,
  getDoc,
  getDocs,
  initTestEnv,
  seedDoc,
} from './setup.js';

const { Firestore } = createRequire(new URL('../../functions/package.json', import.meta.url))(
  '@google-cloud/firestore'
);

const ROLES = {
  'api-admin': { role: 'admin' },
  'api-gerente': { role: 'gerente' },
  'api-interno': { role: 'interno', vendor: 'INTERNO X' },
  'api-vde': { role: 'vendedor', vendor: 'VENDEDOR A' },
  'api-vde-sin-vendor': { role: 'vendedor' },
  'api-vde-minusculas': { role: 'vendedor', vendor: 'vendedor a' },
  'api-viewer': { role: 'viewer', vendor: 'VENDEDOR A' },
  'api-mayusculas': { role: 'ADMIN' },
  'api-desconocido': { role: 'otro', vendor: 'VENDEDOR A' },
  'api-sin-rol': null,
};
const CARTERAS = ['VENDEDOR A', 'VENDEDOR B'];

let servidor;
let base;
let db;

beforeAll(async () => {
  await initTestEnv();
  if (emulatorUnavailable) return;
  await seedDoc('app_config/feature_flags', { cartera_api_enabled: true });
  for (const [uid, rol] of Object.entries(ROLES)) if (rol) await seedDoc(`roles/${uid}`, rol);
  for (const v of CARTERAS) await seedDoc(`cartera_vendor/${v}`, { vendorKey: v, clientes: [] });
  db = new Firestore({
    projectId: 'demo-app-vendedores',
    host: '127.0.0.1:8080',
    ssl: false,
    customHeaders: { Authorization: 'Bearer owner' },
  });
  const auth = {
    verifyIdToken: async (t) => {
      if (t === 'invalido') throw new Error('token');
      return { uid: t };
    },
  };
  servidor = createServer(crearManejador({ auth, db, origenes: [] }));
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}/v1/cartera`;
});
afterAll(async () => {
  if (servidor) await new Promise((r) => servidor.close(r));
  if (db) await db.terminate();
  await cleanupTestEnv();
});

const permitido = (p) =>
  p.then(
    () => true,
    (e) => {
      if (e.code !== 'permission-denied') throw e;
      return false;
    }
  );
const pedir = (ruta, uid) => fetch(base + ruta, { headers: { Authorization: `Bearer ${uid}` } });

describe('permisos: API contra firestore.rules', () => {
  it.each(Object.keys(ROLES).flatMap((uid) => CARTERAS.map((v) => [uid, v])))(
    '%s sobre %s',
    async (uid, vendedor) => {
      if (emulatorUnavailable) return;
      const reglas = await permitido(getDoc(doc(authedDb(uid), 'cartera_vendor', vendedor)));
      const { status } = await pedir(`/${encodeURIComponent(vendedor)}`, uid);
      expect(status).toBe(reglas ? 200 : 403);
    }
  );

  it.each(Object.keys(ROLES))('%s: la lista completa', async (uid) => {
    if (emulatorUnavailable) return;
    const reglas = await permitido(getDocs(collection(authedDb(uid), 'cartera_vendor')));
    const r = await pedir('', uid);
    const vistos = r.status === 200 ? (await r.json()).map((x) => x.vendorKey) : [];
    if (reglas) expect(vistos.sort()).toEqual(CARTERAS);
    else expect(vistos.filter((v) => v !== ROLES[uid]?.vendor)).toEqual([]);
  });

  it('las reglas dejan ver exactamente lo esperado (la comparación no pasa en vacío)', async () => {
    if (emulatorUnavailable) return;
    const ve = async (uid, v) => permitido(getDoc(doc(authedDb(uid), 'cartera_vendor', v)));
    expect(await ve('api-interno', 'VENDEDOR B')).toBe(true);
    expect(await ve('api-vde', 'VENDEDOR A')).toBe(true);
    expect(await ve('api-vde', 'VENDEDOR B')).toBe(false);
  });

  it('sin sesión: 401', async () => {
    if (emulatorUnavailable) return;
    expect((await fetch(`${base}/VENDEDOR%20A`)).status).toBe(401);
    expect((await pedir('/VENDEDOR%20A', 'invalido')).status).toBe(401);
  });
});
