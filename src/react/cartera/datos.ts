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
  metadata: { fromCache: boolean };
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

/**
 * Qué pidió este usuario al servidor desde la última foto. Solo nombres de
 * vendedores. Evita repetir lecturas el mismo día, y la copia local de Firestore
 * se usa únicamente para lo anotado acá.
 */
const CLAVE_PEDIDAS = 'cartera_pedidas';
interface Pedidas {
  vendedores: string[];
  /** Se bajaron todas: `vendedores` es la lista para elegir. */
  todas: boolean;
}

export function datosFirestore(
  db: FirestoreCartera,
  { uid, minima = () => null, ahora = () => new Date() }: Opciones
): DatosCartera {
  const coleccion = db.collection('cartera_vendor');
  const memoria = crearMemoria(ahora, minima);

  const pedidas = (): Pedidas => {
    try {
      const p = JSON.parse(localStorage.getItem(CLAVE_PEDIDAS) || 'null');
      if (p?.uid === uid && p.foto === fotoEsperada(ahora()) && Array.isArray(p.vendedores)) {
        return { vendedores: elegibles(p.vendedores), todas: p.todas === true };
      }
    } catch {
      // Dañado: como si no hubiera nada.
    }
    return { vendedores: [], todas: false };
  };
  const anotar = (p: Pedidas) => {
    try {
      localStorage.setItem(
        CLAVE_PEDIDAS,
        JSON.stringify({ uid, foto: fotoEsperada(ahora()), ...p })
      );
    } catch {
      // Sin lugar o en modo privado: se vuelve a pedir la próxima vez.
    }
  };
  // Sin señal Firestore responde con lo que haya guardado: eso no cuenta como pedido.
  const sirve = (f: { metadata: { fromCache: boolean } }, doc: DocCartera) =>
    !f.metadata.fromCache && esFotoVigente(doc, ahora(), minima());

  return {
    vendedores: unPedidoPorVez(async () => {
      const antes = pedidas();
      if (antes.todas) return antes.vendedores;
      const todas = await coleccion.get();
      const docs = todas.docs.map((d) => [d.id, d.data() as DocCartera] as const);
      for (const [id, doc] of docs) memoria.guardar(id, doc);
      const vendedores = elegibles(docs.map(([id]) => id));
      if (docs.length > 0 && docs.every(([, doc]) => sirve(todas, doc))) {
        anotar({ vendedores, todas: true });
      }
      return vendedores;
    }),

    leer: unPedidoPorVez(async (vendedor: string) => {
      const enMemoria = memoria.buscar(vendedor);
      if (enMemoria !== undefined) return enMemoria;
      const ref = coleccion.doc(vendedor);
      const antes = pedidas();
      if (antes.vendedores.includes(vendedor)) {
        // Rechaza si no tiene la copia: no es un error.
        const local = await ref.get({ source: 'cache' }).catch(() => null);
        if (local?.exists) {
          const doc = local.data() as DocCartera;
          if (esFotoVigente(doc, ahora(), minima())) return memoria.guardar(vendedor, doc);
        }
      }
      const foto = await ref.get();
      if (!foto.exists) return memoria.guardar(vendedor, null);
      const doc = foto.data() as DocCartera;
      if (sirve(foto, doc) && !antes.vendedores.includes(vendedor)) {
        anotar({ ...antes, vendedores: [...antes.vendedores, vendedor] });
      }
      return memoria.guardar(vendedor, doc);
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
