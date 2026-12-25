/** Una fila de la cartera, tal como se guarda en `cartera_vendor/{vendedor}.clientes`. */
export interface ClienteCartera {
  clientId: string | null | undefined;
  cardCode: string | null;
  clientName: string | null;
  provincia: string | null;
  localidad: string | null;
  cliTipo: string | null;
  /** Fechas en formato YYYY-MM-DD. */
  ultimaVisitaPresencial: string | null;
  diasSinVisitaPresencial: number | null;
  ultimoContacto: string | null;
  diasSinContacto: number | null;
  ultimaCompra: string | null;
  diasSinCompra: number | null;
  facturado12M: number;
  /** Negativo = saldo a favor del cliente. */
  deudaAbierta: number;
}

export interface ContadoresCartera {
  total: number;
  baseActiva90d: number;
  /** Cuenta visitas presenciales, no compras. */
  dormidosVisita30d: number;
  dormidosCompra90d: number;
  nuncaVisitados: number;
  nuncaCompraron: number;
}

/** Documento `cartera_vendor/{vendedor}`: la foto de las 4 AM. */
export interface DocCartera {
  vendorKey: string;
  vendorNameDisplay: string;
  snapshotAt: string;
  /** YYYY-MM-DD en hora argentina. */
  snapshotDate: string;
  counts: ContadoresCartera;
  clientes: ClienteCartera[];
}

/** Filtros de la pantalla. `todos` muestra la cartera completa. */
export type FiltroCartera = 'todos' | Exclude<keyof ContadoresCartera, 'total'>;

export type SentidoOrden = 'asc' | 'desc';
