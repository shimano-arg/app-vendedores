/**
 * R24 P5.B — nav-items extendidos con iconos.
 *
 * Fuente de verdad del set de modulos: `@shimano/shared` (`NAV_ITEMS`).
 * Aqui mapeamos label → icono. Esta lista es solo presentation-layer:
 * el gating real sigue siendo por `filterNavForRole`.
 *
 * Tambien listamos los modulos "transversales" que viven fuera del
 * sidebar legacy pero el modern Next.js ya expone (`/planner`,
 * `/buyer`, `/forecast`, `/targets`, `/exportaciones`, `/catalog`).
 */

import type { ReactNode } from 'react';
import type { NavItem } from '@shimano/shared';
import {
  BellIcon,
  BoxIcon,
  BuyerIcon,
  ChartIcon,
  ClockIcon,
  CogIcon,
  ExportIcon,
  HomeIcon,
  ListIcon,
  MapIcon,
  PlanIcon,
  ShieldIcon,
  ShoppingCartIcon,
  TargetIcon,
  TruckIcon,
  UserIcon,
  UsersIcon,
} from './icons';

/**
 * Se lista por `href` para mantener estable la API. Si un href no
 * figura en el map, el sidebar cae a un icono genérico (ListIcon).
 */
const ICON_BY_HREF: Record<string, (p: { width?: number; height?: number }) => ReactNode> = {
  '/': HomeIcon,
  '/inicio': HomeIcon,
  '/catalog': BoxIcon,
  '/productos': BoxIcon,
  '/clientes': UsersIcon,
  '/pedidos': ShoppingCartIcon,
  '/vendedor': UserIcon,
  '/usuarios': UsersIcon,
  '/permisos': ShieldIcon,
  '/seguimiento': MapIcon,
  '/mapa': MapIcon,
  '/notifications': BellIcon,
  '/stock-asignado': BoxIcon,
  '/backorder': ClockIcon,
  '/lista-de-espera': ListIcon,
  '/reparto': TruckIcon,
  '/admin': CogIcon,
  '/planner': PlanIcon,
  '/buyer': BuyerIcon,
  '/forecast': ChartIcon,
  '/targets': TargetIcon,
  '/exportaciones': ExportIcon,
};

export function iconForHref(href: string) {
  const Component = ICON_BY_HREF[href] ?? ListIcon;
  return <Component />;
}

/**
 * Items adicionales que no estan en `@shimano/shared/NAV_ITEMS` pero
 * el shell Modern quiere exhibir (por ejemplo `/planner`). El filtro
 * por rol sigue aplicando: si el backend no autoriza al usuario a ver
 * ese recurso, el link se omite en render (resource=null → siempre
 * visible por seguridad defense-in-depth; gating real server-side).
 */
export const EXTRA_SHELL_ITEMS: readonly NavItem[] = [
  { href: '/planner', label: 'Planner', resource: null },
  { href: '/buyer', label: 'Comprador', resource: null },
  { href: '/forecast', label: 'Forecast', resource: null },
  { href: '/targets', label: 'Objetivos', resource: null },
  { href: '/exportaciones', label: 'Exportaciones', resource: null },
  { href: '/mapa', label: 'Mapa Argentina', resource: null },
];

/**
 * Secciones logicas del sidebar. Agrupa items por domain (negocio,
 * administracion). Preserva el orden del legacy.
 */
export interface NavSection {
  readonly label: string;
  readonly items: readonly NavItem[];
}

export function groupNavBySections(items: readonly NavItem[]): readonly NavSection[] {
  const operatives = ['/inicio', '/', '/catalog', '/productos', '/clientes', '/pedidos', '/stock-asignado', '/backorder', '/lista-de-espera', '/reparto', '/seguimiento', '/mapa', '/notifications'];
  const planning = ['/planner', '/forecast', '/targets', '/buyer', '/exportaciones'];
  const admin = ['/vendedor', '/usuarios', '/permisos', '/admin'];

  const inSection = (hrefs: string[]) => (i: NavItem) => hrefs.includes(i.href);

  const sections: NavSection[] = [];
  const op = items.filter(inSection(operatives));
  const pl = items.filter(inSection(planning));
  const ad = items.filter(inSection(admin));

  if (op.length > 0) sections.push({ label: 'Operativo', items: op });
  if (pl.length > 0) sections.push({ label: 'Planificacion', items: pl });
  if (ad.length > 0) sections.push({ label: 'Administracion', items: ad });

  // fallback: lo que no cayo en ninguna seccion
  const covered = new Set([...op, ...pl, ...ad].map((i) => i.href));
  const rest = items.filter((i) => !covered.has(i.href));
  if (rest.length > 0) sections.push({ label: 'Otros', items: rest });

  return sections;
}
