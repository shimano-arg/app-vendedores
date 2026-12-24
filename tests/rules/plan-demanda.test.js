import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  authedDb,
  cleanupTestEnv,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  initTestEnv,
  query,
  seedCanonicalRoles,
  seedDoc,
  setDoc,
  UID,
  where,
} from './setup.js';

const COLECCIONES = [
  'plan_demanda',
  'plan_demanda_cambios',
  'plan_demanda_articulos',
  'plan_demanda_referencia',
  'plan_demanda_en_camino',
];

beforeAll(async () => {
  await initTestEnv();
});
afterAll(async () => {
  await cleanupTestEnv();
});
beforeEach(async () => {
  await seedCanonicalRoles();
  for (const col of COLECCIONES) await seedDoc(`${col}/D001`, { vendorKey: 'VDE_GONZALO', n: 1 });
  await seedDoc('app_config/plan_demanda_config', { pausado: false });
});

describe.each(COLECCIONES)('/%s', (col) => {
  it.each(['vendor', 'interno', 'admin', 'gerente', 'viewer'])(
    '%s no lee ni escribe',
    async (rol) => {
      const db = authedDb(UID[rol]);
      await assertFails(getDoc(doc(db, col, 'D001')));
      await assertFails(getDocs(collection(db, col)));
      await assertFails(
        getDocs(query(collection(db, col), where('vendorKey', '==', 'VDE_GONZALO')))
      );
      await assertFails(setDoc(doc(db, col, 'nuevo'), { n: 1 }));
      await assertFails(deleteDoc(doc(db, col, 'D001')));
    }
  );
});

describe('/app_config/plan_demanda_config', () => {
  it('lo lee un vendedor y solo lo cambia un admin', async () => {
    const ruta = ['app_config', 'plan_demanda_config'];
    await assertSucceeds(getDoc(doc(authedDb(UID.vendor), ...ruta)));
    await assertFails(setDoc(doc(authedDb(UID.vendor), ...ruta), { pausado: true }));
    await assertSucceeds(setDoc(doc(authedDb(UID.admin), ...ruta), { pausado: true }));
  });
});
