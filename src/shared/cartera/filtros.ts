import type { ClienteCartera, ContadoresCartera, SentidoOrden } from './tipos';

type DatosFiltro = Pick<
  ClienteCartera,
  'ultimaVisitaPresencial' | 'diasSinVisitaPresencial' | 'ultimaCompra' | 'diasSinCompra'
>;

const mayorQue = (dias: number | null | undefined, tope: number) =>
  dias !== null && dias !== undefined && dias > tope;

/** Una sola definición por grupo: la usan los contadores del servidor y los filtros de la pantalla. */
const GRUPOS: Record<Exclude<keyof ContadoresCartera, 'total'>, (c: DatosFiltro) => boolean> = {
  baseActiva90d: (c) =>
    c.diasSinCompra !== null && c.diasSinCompra !== undefined && c.diasSinCompra <= 90,
  dormidosVisita30d: (c) => mayorQue(c.diasSinVisitaPresencial, 30),
  dormidosCompra90d: (c) => mayorQue(c.diasSinCompra, 90),
  nuncaVisitados: (c) =>
    c.ultimaVisitaPresencial === null || c.ultimaVisitaPresencial === undefined,
  nuncaCompraron: (c) => c.ultimaCompra === null || c.ultimaCompra === undefined,
};

const esGrupo = (chip: string): chip is keyof typeof GRUPOS => Object.keys(GRUPOS).includes(chip);

export function computeCounts(clientes: readonly DatosFiltro[]): ContadoresCartera {
  const contar = (grupo: keyof typeof GRUPOS) => clientes.filter(GRUPOS[grupo]).length;
  return {
    total: clientes.length,
    baseActiva90d: contar('baseActiva90d'),
    dormidosVisita30d: contar('dormidosVisita30d'),
    dormidosCompra90d: contar('dormidosCompra90d'),
    nuncaVisitados: contar('nuncaVisitados'),
    nuncaCompraron: contar('nuncaCompraron'),
  };
}

/** Un filtro desconocido (incluido `todos`) devuelve una copia de la lista entera. */
export function applyChipFilter<T extends DatosFiltro>(
  clientes: readonly T[] | null | undefined,
  chip: string
): T[] {
  if (!Array.isArray(clientes)) return [];
  return esGrupo(chip) ? clientes.filter(GRUPOS[chip]) : clientes.slice();
}

/** Ordena una copia por columna. Los vacíos van siempre al final. */
export function sortClientes<T extends object>(
  clientes: readonly T[] | null | undefined,
  sortBy: string,
  sortDir: SentidoOrden
): T[] {
  if (!Array.isArray(clientes)) return [];
  const sentido = sortDir === 'asc' ? 1 : -1;
  const valor = (c: T) => (c as Record<string, unknown>)[sortBy];
  return clientes.slice().sort((a, b) => {
    const av = valor(a);
    const bv = valor(b);
    const aVacio = av === null || av === undefined;
    const bVacio = bv === null || bv === undefined;
    if (aVacio || bVacio) return Number(aVacio) - Number(bVacio);
    if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sentido;
    return String(av).localeCompare(String(bv)) * sentido;
  });
}
