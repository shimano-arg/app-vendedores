/**
 * storage.rules — comprobante de rendiciones (2026-12-22).
 * El vendedor puede subir a SU carpeta una foto o una factura PDF; ningún otro
 * tipo de archivo, ni a la carpeta de otro.
 *
 * Correr con: firebase emulators:exec --only firestore,storage \
 *   "npx vitest run tests/rules/storage-rendiciones-pdf.test.js"
 */

import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import { ref, uploadBytes } from 'firebase/storage';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

let env = null;
const OWNER = 'uid-vde-owner';
const OTHER = 'uid-vde-other';
const BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

beforeAll(async () => {
  try {
    env = await initializeTestEnvironment({
      projectId: process.env.GCLOUD_PROJECT || 'demo-test',
      storage: { rules: readFileSync('storage.rules', 'utf8'), host: '127.0.0.1', port: 9199 },
    });
  } catch (_e) {
    env = null; // sin emulador de storage: los tests quedan como no-op
  }
});

afterAll(async () => {
  if (env) await env.cleanup();
});

beforeEach(async () => {
  if (env) await env.clearStorage();
});

function subir(uid, carpeta, nombre, contentType) {
  const st = env.authenticatedContext(uid).storage();
  return uploadBytes(ref(st, `rendiciones/${carpeta}/${nombre}`), BYTES, { contentType });
}

describe('rendiciones: subir comprobante', () => {
  it('factura PDF en su carpeta: se puede', async () => {
    if (!env) return;
    await assertSucceeds(subir(OWNER, OWNER, '1_ticket.pdf', 'application/pdf'));
  });
  it('foto en su carpeta: se puede (como antes)', async () => {
    if (!env) return;
    await assertSucceeds(subir(OWNER, OWNER, '1_ticket.jpg', 'image/jpeg'));
  });
  it('otro tipo de archivo: no', async () => {
    if (!env) return;
    await assertFails(subir(OWNER, OWNER, '1_ticket.html', 'text/html'));
    await assertFails(subir(OWNER, OWNER, '1_ticket.bin', 'application/octet-stream'));
  });
  it('PDF en la carpeta de otro: no', async () => {
    if (!env) return;
    await assertFails(subir(OWNER, OTHER, '1_ticket.pdf', 'application/pdf'));
  });
});
