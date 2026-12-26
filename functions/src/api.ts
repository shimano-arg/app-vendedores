/** Arma la API con Firebase. Es el único archivo de la API que conoce el SDK. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import type { DocCartera } from '../../src/shared/cartera/tipos';
import { crearApi } from './api/app';
import type { ResumenCartera } from './api/cartera';

export { crearApi };

interface Foto {
  exists: boolean;
  data(): unknown;
}
interface Base {
  doc(ruta: string): { get(): Promise<Foto> };
  collection(nombre: string): {
    doc(id: string): { get(): Promise<Foto> };
    select(...campos: string[]): { get(): Promise<{ docs: Foto[] }> };
  };
}
export interface DepsManejador {
  auth: { verifyIdToken(token: string, revisarRevocada: boolean): Promise<{ uid: string }> };
  db: Base;
  origenes: string[];
}

/** El interruptor se relee como mucho una vez por minuto por instancia. */
const VIGENCIA_INTERRUPTORES_MS = 60_000;

export function crearManejador({ auth, db, origenes }: DepsManejador) {
  let guardado: { hasta: number; valor: Record<string, unknown> | null } | null = null;
  const datos = async <T>(foto: Promise<Foto>) => {
    const f = await foto;
    return f.exists ? (f.data() as T) : null;
  };

  const app = crearApi({
    origenes,
    verificarToken: async (token) => (await auth.verifyIdToken(token, true)).uid,
    leerRol: (uid) => datos(db.collection('roles').doc(uid).get()),
    leerInterruptores: async () => {
      if (!guardado || guardado.hasta < Date.now()) {
        const valor = await datos<Record<string, unknown>>(
          db.doc('app_config/feature_flags').get()
        );
        guardado = { valor, hasta: Date.now() + VIGENCIA_INTERRUPTORES_MS };
      }
      return guardado.valor;
    },
    cartera: {
      leer: (vendedor) => datos<DocCartera>(db.collection('cartera_vendor').doc(vendedor).get()),
      resumenes: async () => {
        const { docs } = await db
          .collection('cartera_vendor')
          .select('vendorKey', 'snapshotAt', 'snapshotDate', 'counts')
          .get();
        return docs.map((d) => d.data() as ResumenCartera);
      },
    },
    registrarError: (e) => console.error('api error', e),
  });
  return getRequestListener(app.fetch, { overrideGlobalObjects: false }) as (
    req: IncomingMessage,
    res: ServerResponse
  ) => Promise<void>;
}
