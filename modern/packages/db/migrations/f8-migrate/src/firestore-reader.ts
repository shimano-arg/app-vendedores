/**
 * Firestore reader stub (admin SDK).
 *
 * El binding real vive en una segunda ola; aqui exponemos la interfaz
 * y una implementacion que lanza "no implementado" para que --source=firestore
 * falle con mensaje claro mientras no haya autorizacion para habilitarla.
 */

export interface FirestoreReader {
  listCollection<T>(collection: string): Promise<T[]>;
}

export function createFirestoreReader(_project: string): FirestoreReader {
  return {
    async listCollection<T>(collection: string): Promise<T[]> {
      throw new Error(
        `FirestoreReader no implementado en prototipo. ` +
          `Collection solicitada: ${collection}. ` +
          `Habilitar con Admin SDK + service account lector en segunda ola F8.`,
      );
    },
  };
}
