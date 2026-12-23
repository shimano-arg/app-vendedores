import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
  assertFails,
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
  updateDoc,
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
  await seedDoc('remitos_nur/100001', { remito: '100001' });
  await seedDoc('remitos_nur/_config', { planillaId: 'x' });
  await seedDoc('pedidos/propio', {
    ownerUid: UID.vendor,
    assignedVendorUid: UID.vendor,
    stage: 'confirmed',
    lines: [],
  });
});

describe('/remitos_nur', () => {
  it.each(['vendor', 'interno', 'gerente', 'admin', 'viewer'])(
    '%s no lee ni escribe',
    async (rol) => {
      const db = authedDb(UID[rol]);
      await assertFails(getDoc(doc(db, 'remitos_nur', '100001')));
      await assertFails(getDoc(doc(db, 'remitos_nur', '_config')));
      await assertFails(getDocs(collection(db, 'remitos_nur')));
      await assertFails(setDoc(doc(db, 'remitos_nur', 'nuevo'), { remito: '1' }));
      await assertFails(deleteDoc(doc(db, 'remitos_nur', '100001')));
    }
  );
});

describe('/pedidos y el dato de NUR', () => {
  it.each(['vendor', 'interno'])('%s no puede escribir depositoNur', async (rol) => {
    await assertFails(updateDoc(doc(authedDb(UID[rol]), 'pedidos', 'propio'), { depositoNur: [] }));
  });
  it('el vendedor no puede listar pedidos de otro', async () => {
    const db = authedDb(UID.vendor);
    await assertFails(
      getDocs(query(collection(db, 'pedidos'), where('ownerUid', '==', 'uid-otro')))
    );
  });
});
