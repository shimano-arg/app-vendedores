/**
 * Pedidos recomendados: el navegador no lee ni escribe las colecciones. El
 * alcance por cartera lo decide una función, así ningún vendedor ve la de otro.
 */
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

beforeAll(async () => {
  await initTestEnv();
});
afterAll(async () => {
  await cleanupTestEnv();
});
beforeEach(async () => {
  await seedCanonicalRoles();
  await seedDoc('pedidos_recomendados/C001', { assignedVendor: 'VENDEDOR', total: 1 });
  await seedDoc('pedidos_recomendados_eventos/E001', { tipo: 'vista' });
  await seedDoc('app_config/recomendados_config', { pausado: false });
});

describe.each(['pedidos_recomendados', 'pedidos_recomendados_eventos'])('/%s', (col) => {
  const id = col === 'pedidos_recomendados' ? 'C001' : 'E001';
  it.each(['vendor', 'admin', 'viewer'])('%s no lee ni escribe', async (rol) => {
    const db = authedDb(UID[rol]);
    await assertFails(getDoc(doc(db, col, id)));
    await assertFails(getDocs(collection(db, col)));
    await assertFails(getDocs(query(collection(db, col), where('assignedVendor', '==', 'X'))));
    await assertFails(setDoc(doc(db, col, 'nuevo'), { total: 1 }));
    await assertFails(deleteDoc(doc(db, col, id)));
  });
});

describe('/app_config/recomendados_config', () => {
  it('lo lee un vendedor y solo lo cambia un admin', async () => {
    const ruta = ['app_config', 'recomendados_config'];
    await assertSucceeds(getDoc(doc(authedDb(UID.vendor), ...ruta)));
    await assertFails(setDoc(doc(authedDb(UID.vendor), ...ruta), { pausado: true }));
    await assertSucceeds(setDoc(doc(authedDb(UID.admin), ...ruta), { pausado: true }));
  });
});
