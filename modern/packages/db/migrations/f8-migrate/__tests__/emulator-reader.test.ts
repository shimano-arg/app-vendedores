/**
 * R18 §8 — reader emulator tests.
 *
 * NO requiere Firestore Emulator Suite corriendo: usa
 * makeMemoryReaderExtended + loadFirestoreSeedFixtures.
 *
 * Verifica:
 *   - Fixtures se cargan desde fixtures/firestore-seed/*.json.
 *   - Subcoleccion visita/{id}/photos leible (shape nuevo).
 *   - photos[] embedded tambien leible (shape viejo).
 *   - Documenta shape finding en docs/archive/r17-r24/R18_F8_SHAPE_REAL.md.
 */

import { describe, expect, it } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  loadFirestoreSeedFixtures,
  makeMemoryReaderExtended,
} from '../src/firestore-reader-emulator.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(__dirname, '..', 'fixtures', 'firestore-seed');

describe('R18 §8 emulator reader (memory variant)', () => {
  it('loadFirestoreSeedFixtures carga 3 colecciones + subcolecciones', async () => {
    const data = await loadFirestoreSeedFixtures(FIXTURES_DIR);
    expect(data.collections.has('pedidos')).toBe(true);
    expect(data.collections.has('clientes')).toBe(true);
    expect(data.collections.has('visits')).toBe(true);

    // pedidos/PED-SYN-001 tiene subcollection 'lines'.
    const pedidoSubs = data.subcollections.get('pedidos/PED-SYN-001');
    expect(pedidoSubs?.has('lines')).toBe(true);
    const lines = pedidoSubs?.get('lines') as unknown[];
    expect(lines.length).toBe(2);

    // visits/VIS-SYN-002 tiene subcollection 'photos' (shape nuevo).
    const visitSubs = data.subcollections.get('visits/VIS-SYN-002');
    expect(visitSubs?.has('photos')).toBe(true);
  });

  it('reader lista subcoleccion visits/{id}/photos (shape nuevo)', async () => {
    const data = await loadFirestoreSeedFixtures(FIXTURES_DIR);
    const reader = makeMemoryReaderExtended(data);

    const photos = await reader.listSubcollections<{ id: string; sha256: string }>(
      'visits/VIS-SYN-002',
      'photos',
    );
    expect(photos.length).toBe(1);
    expect(photos[0]!.id).toBe('P2');
  });

  it('reader devuelve photos[] embedded en el doc (shape viejo)', async () => {
    const data = await loadFirestoreSeedFixtures(FIXTURES_DIR);
    const reader = makeMemoryReaderExtended(data);

    // VIS-SYN-001 tiene photos[] inline en el doc (no subcollection).
    const visits = await reader.listCollection<{ id: string; photos?: unknown[] }>('visits');
    const v1 = visits.find((v) => v.id === 'VIS-SYN-001');
    expect(v1).toBeDefined();
    expect(Array.isArray(v1!.photos)).toBe(true);
    expect(v1!.photos?.length).toBe(1);

    // Y VIS-SYN-002 NO tiene photos[] inline (debe venir de subcollection).
    const v2 = visits.find((v) => v.id === 'VIS-SYN-002');
    expect(v2).toBeDefined();
    expect(v2!.photos).toBeUndefined();
  });

  it('getDoc devuelve null si no existe', async () => {
    const data = await loadFirestoreSeedFixtures(FIXTURES_DIR);
    const reader = makeMemoryReaderExtended(data);
    const missing = await reader.getDoc<unknown>('clientes/CARD-DOES-NOT-EXIST');
    expect(missing).toBeNull();
  });

  it('getDoc devuelve el doc si existe', async () => {
    const data = await loadFirestoreSeedFixtures(FIXTURES_DIR);
    const reader = makeMemoryReaderExtended(data);
    const cli = await reader.getDoc<{ id: string; cardCode: string }>('clientes/CARD-9001');
    expect(cli).not.toBeNull();
    expect(cli!.cardCode).toBe('CARD-9001');
  });

  it('pedidos shape mezclado: subcollection + embedded coexisten', async () => {
    const data = await loadFirestoreSeedFixtures(FIXTURES_DIR);
    const reader = makeMemoryReaderExtended(data);

    const pedidos = await reader.listCollection<{
      id: string;
      lines?: unknown[];
    }>('pedidos');
    const p1 = pedidos.find((p) => p.id === 'PED-SYN-001');
    const p2 = pedidos.find((p) => p.id === 'PED-SYN-002');

    // PED-SYN-001: lines en subcollection, no inline.
    expect(p1!.lines).toBeUndefined();
    const lines1 = await reader.listSubcollections<unknown>('pedidos/PED-SYN-001', 'lines');
    expect(lines1.length).toBe(2);

    // PED-SYN-002: lines embedded en el doc.
    expect(Array.isArray(p2!.lines)).toBe(true);
    expect(p2!.lines?.length).toBe(1);
  });
});
