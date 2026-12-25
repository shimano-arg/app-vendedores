/** admin_2fa: lo lee y escribe solo el servidor. FALLA si no hay emulador. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertFails,
  authedDb,
  cleanupTestEnv,
  clearTestEnv,
  deleteDoc,
  doc,
  emulatorUnavailable,
  getDoc,
  initTestEnv,
  seedCanonicalRoles,
  seedDoc,
  setDoc,
  UID,
} from './setup.js';

beforeAll(async () => {
  await initTestEnv();
});
afterAll(async () => {
  await cleanupTestEnv();
});
beforeEach(async () => {
  await clearTestEnv();
  await seedCanonicalRoles();
  await seedDoc(`admin_2fa/${UID.admin}`, { factorId: 'F1' });
});

describe('admin_2fa', () => {
  it('el emulador está disponible', () => {
    expect(emulatorUnavailable).toBe(false);
  });

  it('nadie lo lee ni lo escribe desde el navegador, ni un administrador el suyo', async () => {
    for (const uid of [UID.admin, UID.gerente]) {
      const ref = doc(authedDb(uid), 'admin_2fa', UID.admin);
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, { factorId: 'OTRO' }));
      await assertFails(deleteDoc(ref));
    }
  });
});
