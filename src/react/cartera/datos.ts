/** De dónde salen las carteras. Dos orígenes con la misma interfaz: Firestore directo o la API. */
import { esFotoVigente, fotoEsperada } from '../../shared/cartera/foto';
import type { DocCartera } from '../../shared/cartera/tipos';
import { VENDEDORES } from '../../shared/cartera/vista';

export interface DatosCartera {
  /** Vendedores que se pueden elegir, en orden. Para quien ve todas las carteras. */
  vendedores(): Promise<string[]>;
  leer(vendedor: string): Promise<DocCartera | null>;
}

interface Foto {
  id: string;
  exists: boolean;
  data(): unknown;
}
export interface FirestoreCartera {
  collection(nombre: string): {
    get(): Promise<{ docs: Foto[]; metadata: { fromCache: boolean } }>;
    doc(id: string): { get(opciones?: { source: 'cache' }): Promise<Foto> };
  };
}

interface Opciones {
  uid: string;
  /** `cartera_foto_minima`: si cambia, se vuelve a pedir lo que ya se tenía. */
  minima?: () => unknown;
  ahora?: () => Date;
}

/** Dos pedidos iguales al mismo tiempo comparten la respuesta. */
function unPedidoPorVez<A extends string[], T>(pedir: (...a: A) => Promise<T>) {
  const enCurso = new Map<string, Promise<T>>();
  return (...a: A): Promise<T> => {
    const clave = a.join();
    const p = enCurso.get(clave) ?? pedir(...a).finally(() => enCurso.delete(clave));
    enCurso.set(clave, p);
    return p;
  };
}

const elegibles = (claves: string[]) => claves.filter((v) => VENDEDORES.has(v)).sort();

/** Memoria de la sesión. Lo que ya se pidió no se repite hasta la próxima foto. */
function crearMemoria(ahora: () => Date, minima: () => unknown = () => null) {
  const guardado = new Map<string, { doc: DocCartera | null; para: string }>();
  const foto = () => `${fotoEsperada(ahora())} ${minima()}`;
  return {
    guardar(vendedor: string, doc: DocCartera | null) {
      guardado.set(vendedor, { doc, para: foto() });
      return doc;
    },
    /** `undefined` = hay que pedirla. */
    buscar(vendedor: string): DocCartera | null | undefined {
      const g = guardado.get(vendedor);
      return g?.para === foto() ? g.doc : undefined;
    },
  };
}

/** Solo nombres de vendedores: evita bajar todas las carteras otra vez el mismo día. */
const CLAVE_LISTA = 'cartera_vendedores';

export function datosFirestore(
  db: FirestoreCartera,
  { uid, minima = () => null, ahora = () => new Date() }: Opciones
): DatosCartera {
  const coleccion = db.collection('cartera_vendor');
  const memoria = crearMemoria(ahora, minima);

  const listaGuardada = (): string[] | null => {
    try {
      const l = JSON.parse(localStorage.getItem(CLAVE_LISTA) || 'null');
      return l?.uid === uid && l.foto === fotoEsperada(ahora()) && Array.isArray(l.vendedores)
        ? elegibles(l.vendedores)
        : null;
    } catch {
      return null;
    }
  };

  return {
    vendedores: unPedidoPorVez(async () => {
      const guardada = listaGuardada();
      if (guardada) return guardada;
      const { docs, metadata } = await coleccion.get();
      const vendedores = elegibles(docs.map((d) => d.id));
      // Sin señal Firestore responde con lo que haya guardado, que puede estar incompleto.
      let vigentes = docs.length > 0 && !metadata.fromCache;
      for (const d of docs) {
        const doc = d.data() as DocCartera;
        memoria.guardar(d.id, doc);
        vigentes &&= esFotoVigente(doc, ahora(), minima());
      }
      if (vigentes) {
        try {
          localStorage.setItem(
            CLAVE_LISTA,
            JSON.stringify({ uid, foto: fotoEsperada(ahora()), vendedores })
          );
        } catch {
          // Sin lugar o en modo privado: se vuelve a pedir la próxima vez.
        }
      }
      return vendedores;
    }),

    leer: unPedidoPorVez(async (vendedor: string) => {
      const enMemoria = memoria.buscar(vendedor);
      if (enMemoria !== undefined) return enMemoria;
      const ref = coleccion.doc(vendedor);
      // La copia local de Firestore. Rechaza si no la tiene: no es un error.
      const local = await ref.get({ source: 'cache' }).catch(() => null);
      if (local?.exists) {
        const doc = local.data() as DocCartera;
        if (esFotoVigente(doc, ahora(), minima())) return memoria.guardar(vendedor, doc);
      }
      const foto = await ref.get();
      return memoria.guardar(vendedor, foto.exists ? (foto.data() as DocCartera) : null);
    }),
  };
}

export function datosApi(
  base: string,
  token: () => Promise<string>,
  { ahora = () => new Date() }: Pick<Opciones, 'ahora'> = {}
): DatosCartera {
  const memoria = crearMemoria(ahora);
  const pedir = async (ruta: string) => {
    const r = await fetch(`${base}/v1/cartera${ruta}`, {
      headers: { Authorization: `Bearer ${await token()}` },
    });
    if (r.ok) return r.json();
    const { error } = await r.json().catch(() => ({ error: null }));
    if (error === 'no_existe') return null;
    throw Object.assign(new Error('api'), { code: `api-${r.status}` });
  };
  return {
    vendedores: unPedidoPorVez(async () =>
      elegibles((await pedir('')).map((c: { vendorKey: string }) => c.vendorKey))
    ),
    leer: unPedidoPorVez(async (vendedor: string) => {
      const guardada = memoria.buscar(vendedor);
      if (guardada !== undefined) return guardada;
      return memoria.guardar(vendedor, await pedir(`/${encodeURIComponent(vendedor)}`));
    }),
  };
}
