/** Qué muestra la pantalla Cartera. Sin React ni DOM. */
import { applyChipFilter, sortClientes } from './filtros';
import type { ClienteCartera, ContadoresCartera, FiltroCartera, SentidoOrden } from './tipos';

export const TARJETAS: ReadonlyArray<{ filtro: FiltroCartera; nombre: string; color: string }> = [
  { filtro: 'todos', nombre: 'TOTAL CARTERA', color: '#64748b' },
  { filtro: 'baseActiva90d', nombre: 'BASE ACTIVA', color: '#16a34a' },
  { filtro: 'dormidosVisita30d', nombre: 'SIN VISITA HACE 30 DIAS', color: '#ea580c' },
  { filtro: 'dormidosCompra90d', nombre: 'SIN COMPRA HACE 90 DIAS', color: '#dc2626' },
  { filtro: 'nuncaVisitados', nombre: 'NUNCA VISITO/CONTACTO', color: '#7c3aed' },
  { filtro: 'nuncaCompraron', nombre: 'NUNCA COMPRO', color: '#be185d' },
];

export const COLUMNAS: ReadonlyArray<{
  nombre: string;
  orden: keyof ClienteCartera | null;
  alineado: 'left' | 'center' | 'right';
}> = [
  { nombre: 'Cliente', orden: 'clientName', alineado: 'left' },
  { nombre: 'Prov/Loc', orden: null, alineado: 'left' },
  { nombre: 'Tipo', orden: null, alineado: 'center' },
  { nombre: 'Últ. visita', orden: 'diasSinVisitaPresencial', alineado: 'left' },
  { nombre: 'Últ. contacto', orden: 'diasSinContacto', alineado: 'left' },
  { nombre: 'Últ. compra', orden: 'diasSinCompra', alineado: 'left' },
  { nombre: 'Fact 12M', orden: 'facturado12M', alineado: 'right' },
  { nombre: 'Deuda', orden: 'deudaAbierta', alineado: 'right' },
];

/**
 * Vendedores que se pueden elegir. La colección trae además claves que no son
 * vendedores en actividad. Misma lista que la pantalla vieja (hay una prueba).
 */
export const VENDEDORES: ReadonlySet<string> = new Set([
  'FEDERICO CASTELANELLI',
  'GONZALO DE LA ROSA',
  'IOANNIS PALKOUDAKIS',
  'JONATHAN',
  'MAURICIO GIL',
  'PACHI',
  'SANTIAGO ESTEBAN',
]);

export interface Vista {
  filtro: FiltroCartera;
  busqueda: string;
  ordenPor: keyof ClienteCartera;
  sentido: SentidoOrden;
}

export const VISTA_INICIAL: Vista = {
  filtro: 'todos',
  busqueda: '',
  ordenPor: 'diasSinCompra',
  sentido: 'desc',
};

export const cantidad = (c: ContadoresCartera, filtro: FiltroCartera): number =>
  c[filtro === 'todos' ? 'total' : filtro];

/** Tocar la misma columna invierte el orden; una nueva arranca de mayor a menor. */
export function ordenarPor(vista: Vista, columna: keyof ClienteCartera): Vista {
  const invertir = vista.ordenPor === columna && vista.sentido === 'desc';
  return { ...vista, ordenPor: columna, sentido: invertir ? 'asc' : 'desc' };
}

export function filasVisibles(clientes: ClienteCartera[], vista: Vista): ClienteCartera[] {
  const buscado = vista.busqueda.trim().toLowerCase();
  const filtrados = applyChipFilter(clientes, vista.filtro).filter(
    (c) =>
      !buscado ||
      String(c.clientName || '')
        .toLowerCase()
        .includes(buscado)
  );
  return sortClientes(filtrados, vista.ordenPor, vista.sentido);
}

/** 2026-12-05 -> 05/12 */
export function diaMes(fecha: string): string {
  const [, mes = '', dia = ''] = fecha.split('-');
  return `${dia}/${mes}`;
}
