/**
 * Foto de las 4 AM: v_cartera_vendor (BigQuery) -> cartera_vendor/{vendedor} (Firestore).
 * La llama syncCarteraVendorScheduled. No conoce el SDK de Firebase: recibe lo que necesita.
 */
import { computeCounts } from '../../src/shared/cartera/filtros';
import type { ClienteCartera, DocCartera } from '../../src/shared/cartera/tipos';

export { computeCounts };

/** BigQuery devuelve las fechas como texto, como `{ value }` o como Date. */
type FechaBq = string | Date | { value?: unknown } | number | null | undefined;

/** Fila de la vista. Todo opcional: la vista puede traer vacíos en cualquier columna. */
export interface FilaCartera {
  vendor_key?: string | null;
  client_id?: string | null;
  card_code?: string | null;
  client_name?: string | null;
  province?: string | null;
  loc_name?: string | null;
  cli_tipo?: string | null;
  ultima_visita_presencial?: FechaBq;
  dias_sin_visita_presencial?: number | null;
  ultimo_contacto?: FechaBq;
  dias_sin_contacto?: number | null;
  ultima_compra?: FechaBq;
  dias_sin_compra?: number | null;
  facturado_12m?: number | string | null;
  deuda_abierta?: number | string | null;
}

interface Referencia {
  id: string;
}
interface Lote {
  set(ref: Referencia, datos: DocCartera): unknown;
  delete(ref: Referencia): unknown;
  commit(): Promise<unknown>;
}
/** Lo único que este proceso usa de Firestore. */
export interface BaseCartera {
  batch(): Lote;
  collection(nombre: string): {
    doc(id: string): Referencia;
    get(): Promise<{ forEach(cb: (doc: { id: string; ref: Referencia }) => void): void }>;
  };
}

export interface DepsCarteraSync {
  fbDb: BaseCartera;
  bqClient: { query(sql: string): Promise<unknown[]> };
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

export interface ResumenCarteraSync {
  vendorsProcessed: number;
  totalClientes: number;
  deletedOrphans: number;
  snapshotAt: string;
  snapshotDate: string;
}

const CONSULTA = 'SELECT * FROM `app-vendedores-shimano.shimano_app.v_cartera_vendor`';

function fechaIso(v: FechaBq): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object' && typeof v.value === 'string') return v.value;
  return null;
}

/** Fila de BigQuery -> fila del documento de Firestore. */
export function normalizeClienteRow(fila: FilaCartera): ClienteCartera {
  return {
    clientId: fila.client_id,
    cardCode: fila.card_code ?? null,
    clientName: fila.client_name ?? null,
    provincia: fila.province ?? null,
    localidad: fila.loc_name ?? null,
    cliTipo: fila.cli_tipo ?? null,
    ultimaVisitaPresencial: fechaIso(fila.ultima_visita_presencial),
    diasSinVisitaPresencial: fila.dias_sin_visita_presencial ?? null,
    ultimoContacto: fechaIso(fila.ultimo_contacto),
    diasSinContacto: fila.dias_sin_contacto ?? null,
    ultimaCompra: fechaIso(fila.ultima_compra),
    diasSinCompra: fila.dias_sin_compra ?? null,
    facturado12M: Number(fila.facturado_12m) || 0,
    deudaAbierta: Number(fila.deuda_abierta) || 0,
  };
}

/** YYYY-MM-DD en hora argentina. */
function fechaArgentina(d: Date): string {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const parte = (tipo: string, vacio: string) =>
    partes.find((p) => p.type === tipo)?.value ?? vacio;
  return `${parte('year', '0000')}-${parte('month', '00')}-${parte('day', '00')}`;
}

export async function handleSyncCarteraVendor(deps: DepsCarteraSync): Promise<ResumenCarteraSync> {
  const log = deps.log || (() => {});
  const ahora = new Date();
  const snapshotAt = ahora.toISOString();
  const snapshotDate = fechaArgentina(ahora);

  const [filas] = (await deps.bqClient.query(CONSULTA)) as [FilaCartera[]];
  log('syncCarteraVendor: BQ rows fetched', { count: filas.length });

  const porVendedor = new Map<string, ClienteCartera[]>();
  for (const fila of filas) {
    const clave = fila.vendor_key;
    if (!clave) continue;
    const lista = porVendedor.get(clave);
    if (lista) lista.push(normalizeClienteRow(fila));
    else porVendedor.set(clave, [normalizeClienteRow(fila)]);
  }

  const coleccion = deps.fbDb.collection('cartera_vendor');
  const escrituras = deps.fbDb.batch();
  for (const [vendorKey, clientes] of porVendedor) {
    escrituras.set(coleccion.doc(vendorKey), {
      vendorKey,
      vendorNameDisplay: vendorKey,
      snapshotAt,
      snapshotDate,
      counts: computeCounts(clientes),
      clientes,
    });
  }
  await escrituras.commit();
  log('syncCarteraVendor: wrote vendors', { count: porVendedor.size });

  const existentes = await coleccion.get();
  const borrados = deps.fbDb.batch();
  let deletedOrphans = 0;
  existentes.forEach((doc) => {
    if (!porVendedor.has(doc.id)) {
      borrados.delete(doc.ref);
      deletedOrphans++;
    }
  });
  if (deletedOrphans > 0) {
    await borrados.commit();
    log('syncCarteraVendor: deleted orphans', { count: deletedOrphans });
  }

  return {
    vendorsProcessed: porVendedor.size,
    totalClientes: filas.length,
    deletedOrphans,
    snapshotAt,
    snapshotDate,
  };
}
