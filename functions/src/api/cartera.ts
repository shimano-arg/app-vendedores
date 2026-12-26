import type { DocCartera } from '../../../src/shared/cartera/tipos';
import { puedeVerCartera, type Rol, veTodasLasCarteras } from './permisos';

export type ResumenCartera = Pick<
  DocCartera,
  'vendorKey' | 'snapshotAt' | 'snapshotDate' | 'counts'
>;

/** Acceso a los datos. No conoce Firestore: lo arma `functions/src/api.ts`. */
export interface DatosCartera {
  leer(vendedor: string): Promise<DocCartera | null>;
  /** Sin la lista de clientes. */
  resumenes(): Promise<ResumenCartera[]>;
}

export type Resultado<T> = { ok: true; datos: T } | { ok: false; motivo: Motivo };
export type Motivo = 'sin_permiso' | 'no_existe' | 'vendedor_invalido';

const resumir = (d: ResumenCartera): ResumenCartera => ({
  vendorKey: d.vendorKey,
  snapshotAt: d.snapshotAt,
  snapshotDate: d.snapshotDate,
  counts: d.counts,
});

/** Una barra en la clave apuntaría a otra ruta de Firestore. */
const claveValida = (v: string) =>
  v.length > 0 && v.length <= 200 && !v.includes('/') && v !== '.' && v !== '..';

export async function verCartera(
  datos: DatosCartera,
  rol: Rol | null,
  vendedor: string
): Promise<Resultado<DocCartera>> {
  if (!claveValida(vendedor)) return { ok: false, motivo: 'vendedor_invalido' };
  if (!puedeVerCartera(rol, vendedor)) return { ok: false, motivo: 'sin_permiso' };
  const doc = await datos.leer(vendedor);
  return doc ? { ok: true, datos: doc } : { ok: false, motivo: 'no_existe' };
}

/** Las carteras que puede ver: todas, o solo la propia si es vendedor. */
export async function listarCarteras(
  datos: DatosCartera,
  rol: Rol | null
): Promise<Resultado<ResumenCartera[]>> {
  if (veTodasLasCarteras(rol)) return { ok: true, datos: (await datos.resumenes()).map(resumir) };
  const propia = rol?.vendor;
  if (typeof propia !== 'string' || !claveValida(propia) || !puedeVerCartera(rol, propia)) {
    return { ok: false, motivo: 'sin_permiso' };
  }
  const doc = await datos.leer(propia);
  return { ok: true, datos: doc ? [resumir(doc)] : [] };
}
