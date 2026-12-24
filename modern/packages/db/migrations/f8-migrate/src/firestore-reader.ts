/**
 * Firestore reader.
 *
 * R17 §10 F.9: shape real de documentos. Confirmamos aqui dos shapes
 * soportados al nivel del transformer:
 *   - visits.photos[] embedded  -> migramos.
 *   - visits sin photos         -> 0 fotos (subcoleccion no leida).
 *
 * Tres modos:
 *   (a) emulator: emulador local Firestore (FIRESTORE_EMULATOR_HOST).
 *       Requiere la variable en el entorno + firebase-admin dinamico.
 *   (b) admin_sdk: Admin SDK + service account lector. Bloqueado si
 *       no hay autorizacion explicita (R17 §10).
 *   (c) fixtures-shim: no se usa aqui; ver fixtures-loader.ts. Esta
 *       funcion se mantiene disponible para tests que inyecten un
 *       reader stub.
 *
 * Para R17 §10 (sin WIF / sin service account):
 *   - En tests: inyectamos un reader in-memory via makeMemoryReader.
 *   - Emulator es opt-in; deshabilitado por default.
 */

export interface FirestoreReader {
  listCollection<T>(collection: string): Promise<T[]>;
}

/**
 * Admin SDK real. Requiere:
 *   - firebase-admin instalado (no en deps actualmente).
 *   - GOOGLE_APPLICATION_CREDENTIALS apuntando a service account lector.
 *   - Flag --authorized-by=<ticket> en CLI (ver config.ts).
 *
 * Bloqueado por default. Lanza con instrucciones si se intenta.
 */
export function createFirestoreReader(_project: string): FirestoreReader {
  return {
    async listCollection<T>(collection: string): Promise<T[]> {
      throw new Error(
        `FirestoreReader admin-sdk no habilitado. ` +
          `Collection solicitada: ${collection}. ` +
          `Para habilitar: (a) instalar firebase-admin, (b) setear ` +
          `GOOGLE_APPLICATION_CREDENTIALS, (c) correr con --yes-i-am-sure --authorized-by=<ticket>. ` +
          `R17 §10: NO MIGRAR DATOS PRODUCTIVOS sin autorizacion.`,
      );
    },
  };
}

/**
 * Reader emulator. Lee del Firestore Emulator Suite local.
 * No requiere autorizacion (es local). Opt-in via --source=emulator.
 *
 * Shape nota: devuelve los docs TAL CUAL. Si una visita tiene photos[]
 * embedded, se preservan. Si tiene subcoleccion /visits/{id}/photos,
 * NO se lee aqui (fetch adicional); el transformer trata ambos casos.
 */
export function createEmulatorReader(options: {
  projectId: string;
  host?: string;
}): FirestoreReader {
  return {
    async listCollection<T>(collection: string): Promise<T[]> {
      const host = options.host ?? process.env.FIRESTORE_EMULATOR_HOST;
      if (!host) {
        throw new Error(
          'Emulator reader requiere FIRESTORE_EMULATOR_HOST (ej. 127.0.0.1:8080). ' +
            `Collection: ${collection}.`,
        );
      }
      // En este frente dejamos documentada la dependencia opcional y
      // no cargamos firebase-admin (evitamos agregar dep hasta tener
      // uso real). El test F.9 usa makeMemoryReader para no requerir
      // este binding.
      throw new Error(
        `Emulator reader no bindeado en este frente. Instalar firebase-admin ` +
          `y agregar binding en F.9. Collection: ${collection}, host: ${host}, project: ${options.projectId}.`,
      );
    },
  };
}

/**
 * Reader in-memory para tests. Inyecta un Map<coleccion, docs[]>.
 */
export function makeMemoryReader(data: Map<string, unknown[]>): FirestoreReader {
  return {
    async listCollection<T>(collection: string): Promise<T[]> {
      const rows = data.get(collection);
      if (!rows) {
        throw new Error(`memory-reader: coleccion ${collection} no provista`);
      }
      return rows as T[];
    },
  };
}
