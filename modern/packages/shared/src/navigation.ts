import { z } from 'zod';
import { ResourceEnum, type Resource } from './permission.js';
import { UserRoleEnum, type UserRole } from './user.js';

/**
 * R14 §10 Bloque A — Navegacion.
 *
 * Catalogo de items que la nav global sabe renderizar. El set es
 * cerrado (resource) y se filtra en tiempo de render por el rol del
 * usuario (vease resourcesVisibleToRole en permission.ts).
 *
 * Replica el sidebar legacy `index.html` pero formalizado como un
 * array versionado.
 */
export const NavItemSchema = z.object({
  href: z.string().regex(/^\/[A-Za-z0-9\-/]*$/),
  label: z.string().min(1).max(64),
  resource: ResourceEnum.nullable(),
});
export type NavItem = z.infer<typeof NavItemSchema>;

/**
 * NAV_ITEMS core. `resource: null` significa que el item esta
 * siempre visible (p. ej. Inicio). El resto se filtra por el grid
 * de permisos.
 */
export const NAV_ITEMS: readonly NavItem[] = [
  { href: '/', label: 'Inicio', resource: null },
  { href: '/catalog', label: 'Catalogo', resource: 'catalog' },
  { href: '/productos', label: 'Productos', resource: 'productos' },
  { href: '/clientes', label: 'Clientes', resource: 'clientes' },
  { href: '/pedidos', label: 'Pedidos', resource: 'pedidos' },
  { href: '/vendedor', label: 'Vendedores', resource: 'vendedores' },
  { href: '/usuarios', label: 'Usuarios', resource: 'usuarios' },
  { href: '/permisos', label: 'Permisos', resource: 'permisos' },
  // R15 §9 Bloque C — Modulo 6 Seguimiento + Modulo 7 Notificaciones.
  // resource=null: siempre visible en la nav. Los permisos reales
  // se evaluan server-side (requireRole + vendor isolation en los
  // handlers). Extender ResourceEnum queda para un bloque futuro.
  { href: '/seguimiento', label: 'Seguimiento', resource: null },
  { href: '/notifications', label: 'Notificaciones', resource: null },
  // R17 Frente B — Pantallas transaccionales operativas.
  // Mismo tratamiento que seguimiento/notifications: resource=null + gating
  // server-side en el API (requireRole + vendor scope). Ampliar
  // ResourceEnum queda para un bloque futuro.
  { href: '/stock-asignado', label: 'Stock Asignado', resource: null },
  { href: '/backorder', label: 'Backorder', resource: null },
  { href: '/lista-de-espera', label: 'Lista de espera', resource: null },
  { href: '/reparto', label: 'Reparto', resource: null },
  { href: '/admin', label: 'Admin', resource: null },
];

/**
 * Filtra NAV_ITEMS por un set de recursos visibles al rol.
 * Items con resource=null pasan siempre.
 */
export function filterNavForRole(
  items: readonly NavItem[],
  visibleResources: readonly Resource[],
): readonly NavItem[] {
  const vis = new Set(visibleResources);
  return items.filter((i) => i.resource === null || vis.has(i.resource));
}

/**
 * Shortcut para el caso "sin autenticar" / "rol desconocido": solo
 * Inicio. Nunca falla cerrado a nada; rules del backend siguen
 * siendo la fuente de verdad.
 */
export function navForAnonymous(items: readonly NavItem[] = NAV_ITEMS): readonly NavItem[] {
  return items.filter((i) => i.resource === null);
}

/**
 * Por conveniencia exporto el union type del rol aqui tambien,
 * sin duplicar runtime (re-export).
 */
export type { UserRole };
export { UserRoleEnum };
