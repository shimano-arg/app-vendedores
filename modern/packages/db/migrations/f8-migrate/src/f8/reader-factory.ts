/**
 * R19 Frente C §7 — reader factory.
 *
 * Selecciona entre MemoryReader (tests unitarios, fixtures) y
 * Firestore Emulator Reader (tests de integracion + smoke) via el env
 * F8_READER=memory|emulator.
 *
 * Reader PROD (Firestore real via admin SDK) sigue viviendo en
 * firestore-reader.ts::createFirestoreReader; este factory NO lo
 * instancia porque el repo R19 todavia no autoriza ejecutar F8
 * contra Firestore productivo (restriccion explicita R18 §3).
 *
 * Uso:
 *   const reader = await resolveF8Reader({ fixturesDir, projectId: 'f8-test' });
 *   const docs = await reader.listCollection('pedidos');
 */

import type { FirestoreReader } from '../firestore-reader.js';
import { makeMemoryReader } from '../firestore-reader.js';
import {
  createEmulatorReaderExtended,
  makeMemoryReaderExtended,
  loadFirestoreSeedFixtures,
} from '../firestore-reader-emulator.js';
import type { EmulatorReaderExtended } from '../firestore-reader-emulator.js';

export type F8ReaderMode = 'memory' | 'emulator';

export interface ResolveReaderOptions {
  /**
   * Explicit override. Si no se pasa, usa process.env.F8_READER.
   * Default: 'memory'.
   */
  mode?: F8ReaderMode;
  /**
   * Required si mode='memory' O si mode='emulator' y no hay emulator vivo.
   */
  fixturesDir?: string;
  /**
   * Required si mode='emulator'. GCLOUD_PROJECT fallback.
   */
  projectId?: string;
  /**
   * Required si mode='emulator'. Default: env FIRESTORE_EMULATOR_HOST.
   */
  emulatorHost?: string;
  /**
   * Logger opcional.
   */
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

/**
 * Retorna un reader (basico o extendido) segun modo.
 *
 * API: siempre satisface `FirestoreReader`. Si el caller necesita
 * `EmulatorReaderExtended` (subcollections), usar resolveReaderExtended.
 */
export async function resolveF8Reader(
  opts: ResolveReaderOptions,
): Promise<FirestoreReader> {
  return resolveReaderExtended(opts);
}

/**
 * Retorna un reader extendido (compatible con subcollections).
 * Memory variant tambien expone la API extendida.
 */
export async function resolveReaderExtended(
  opts: ResolveReaderOptions,
): Promise<EmulatorReaderExtended> {
  const mode: F8ReaderMode = opts.mode ?? (process.env.F8_READER as F8ReaderMode) ?? 'memory';

  if (mode === 'emulator') {
    const host = opts.emulatorHost ?? process.env.FIRESTORE_EMULATOR_HOST;
    if (!host) {
      throw new Error(
        'F8_READER=emulator requiere FIRESTORE_EMULATOR_HOST o options.emulatorHost ' +
          '(ej. 127.0.0.1:8080).',
      );
    }
    if (!opts.projectId) {
      throw new Error(
        'F8_READER=emulator requiere options.projectId (ej. "f8-test").',
      );
    }
    opts.log?.('reader.factory.emulator', { host, projectId: opts.projectId });
    return createEmulatorReaderExtended({
      projectId: opts.projectId,
      host,
      log: opts.log,
    });
  }

  // mode='memory'
  if (!opts.fixturesDir) {
    throw new Error(
      'F8_READER=memory requiere options.fixturesDir con fixtures JSON.',
    );
  }
  const data = await loadFirestoreSeedFixtures(opts.fixturesDir);
  opts.log?.('reader.factory.memory', {
    collections: data.collections.size,
    subcollections: data.subcollections.size,
  });
  return makeMemoryReaderExtended(data);
}

/**
 * Helper: reader basico sin subcollections (para colecciones legacy).
 */
export function makeBasicMemoryReader(
  data: Map<string, unknown[]>,
): FirestoreReader {
  return makeMemoryReader(data);
}
