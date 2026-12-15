/**
 * R18 §8 — Firestore emulator reader.
 *
 * Reemplaza el stub R17. Lee de `Firestore Emulator Suite` local (NO
 * Firestore productivo). Restricciones R18:
 *   - NO acceder a Firestore productivo.
 *   - NO crear credenciales permanentes.
 *   - Emulator solo con datos sinteticos.
 *
 * Diseño:
 *   - `firebase-admin` se importa dinamicamente. Si no esta instalado,
 *     el reader lanza con mensaje de instalacion. El paquete no agrega
 *     `firebase-admin` como dep fuerte para no obligar a instalar
 *     dependencias nativas en CI.
 *   - `FIRESTORE_EMULATOR_HOST` y `GCLOUD_PROJECT` son los unicos env
 *     vars requeridos; sin service account, sin ADC.
 *   - Soporte para subcollections (pedidos/{id}/lines, visits/{id}/photos).
 *
 * Shape finding: documentado en docs/archive/r17-r24/R18_F8_SHAPE_REAL.md post-run.
 */

import type { FirestoreReader } from './firestore-reader.js';

export interface EmulatorReaderOptions {
  projectId: string;
  /** Host del emulator; default lee FIRESTORE_EMULATOR_HOST. */
  host?: string;
  /** Logger para shape findings. Opcional. */
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

/**
 * Lector de doc individual + subcoleccion.
 */
export interface EmulatorReaderExtended extends FirestoreReader {
  getDoc<T>(path: string): Promise<T | null>;
  listSubcollections<T>(docPath: string, subName: string): Promise<T[]>;
}

/**
 * Carga dinamica de firebase-admin. Separada para que el test unit
 * pueda mockear via vi.mock() o inyectar un reader alternativo.
 */
async function loadFirebaseAdmin(): Promise<unknown> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const m: any = await import('firebase-admin' as string).catch(() => null);
    return m;
  } catch {
    return null;
  }
}

export async function createEmulatorReaderExtended(
  options: EmulatorReaderOptions,
): Promise<EmulatorReaderExtended> {
  const host = options.host ?? process.env.FIRESTORE_EMULATOR_HOST;
  if (!host) {
    throw new Error(
      'Emulator reader requiere FIRESTORE_EMULATOR_HOST (ej. 127.0.0.1:8080) o options.host.',
    );
  }

  const admin = await loadFirebaseAdmin();
  if (admin === null) {
    throw new Error(
      'firebase-admin no esta instalado. Ejecutar: `pnpm add firebase-admin` en ' +
        'packages/db/migrations/f8-migrate antes de usar el emulator reader.',
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const a = admin as any;
  // GCLOUD_PROJECT es el fallback estandar del SDK.
  process.env.FIRESTORE_EMULATOR_HOST = host;
  process.env.GCLOUD_PROJECT = options.projectId;

  // Init solo si no hay app ya inicializada.
  if (!a.apps || a.apps.length === 0) {
    a.initializeApp({ projectId: options.projectId });
  }

  const db = a.firestore();

  return {
    async listCollection<T>(collection: string): Promise<T[]> {
      options.log?.('emulator.listCollection', { collection });
      const snap = await db.collection(collection).get();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return snap.docs.map((d: any) => ({ id: d.id, ...d.data() })) as T[];
    },
    async getDoc<T>(path: string): Promise<T | null> {
      options.log?.('emulator.getDoc', { path });
      const d = await db.doc(path).get();
      if (!d.exists) return null;
      return { id: d.id, ...d.data() } as T;
    },
    async listSubcollections<T>(docPath: string, subName: string): Promise<T[]> {
      options.log?.('emulator.listSubcollections', { docPath, subName });
      const snap = await db.doc(docPath).collection(subName).get();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return snap.docs.map((d: any) => ({ id: d.id, ...d.data() })) as T[];
    },
  };
}

/**
 * Reader en-memoria que emula la API del extended reader. Usado por
 * tests que no requieren bootear el emulator pero necesitan verificar
 * la logica de subcoleccion (p.ej. photos[] embedded vs sub).
 */
export function makeMemoryReaderExtended(data: {
  collections: Map<string, unknown[]>;
  docs?: Map<string, unknown>;
  subcollections?: Map<string, Map<string, unknown[]>>;
}): EmulatorReaderExtended {
  return {
    async listCollection<T>(collection: string): Promise<T[]> {
      const rows = data.collections.get(collection);
      if (!rows) throw new Error(`memory-ext: coleccion ${collection} no provista`);
      return rows as T[];
    },
    async getDoc<T>(path: string): Promise<T | null> {
      const v = data.docs?.get(path);
      return (v as T | undefined) ?? null;
    },
    async listSubcollections<T>(docPath: string, subName: string): Promise<T[]> {
      const sub = data.subcollections?.get(docPath);
      if (!sub) return [];
      const rows = sub.get(subName);
      return (rows as T[] | undefined) ?? [];
    },
  };
}

/**
 * Helper: carga fixtures sinteticos desde disco (fixtures/firestore-seed/*.json).
 * Esquema de los fixtures:
 *   - { collection: string, docs: [{ id, ...fields, _subcollections?: { name: [...] } }] }
 *
 * NO contiene datos productivos (usa ids CARD-XXXX, VEND-SIM-XX).
 */
export async function loadFirestoreSeedFixtures(dir: string): Promise<{
  collections: Map<string, unknown[]>;
  docs: Map<string, unknown>;
  subcollections: Map<string, Map<string, unknown[]>>;
}> {
  const { readdirSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');

  const collections = new Map<string, unknown[]>();
  const docs = new Map<string, unknown>();
  const subcollections = new Map<string, Map<string, unknown[]>>();

  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  for (const f of files) {
    const raw = JSON.parse(readFileSync(join(dir, f), 'utf8')) as {
      collection: string;
      docs: Array<Record<string, unknown> & { id: string; _subcollections?: Record<string, unknown[]> }>;
    };
    const collDocs: unknown[] = [];
    for (const d of raw.docs) {
      const { _subcollections, ...rest } = d;
      collDocs.push(rest);
      docs.set(`${raw.collection}/${d.id}`, rest);
      if (_subcollections) {
        const subMap = new Map<string, unknown[]>();
        for (const [subName, items] of Object.entries(_subcollections)) {
          subMap.set(subName, items);
        }
        subcollections.set(`${raw.collection}/${d.id}`, subMap);
      }
    }
    collections.set(raw.collection, collDocs);
  }

  return { collections, docs, subcollections };
}
