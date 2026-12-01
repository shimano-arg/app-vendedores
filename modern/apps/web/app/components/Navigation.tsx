import Link from 'next/link';
import {
  NAV_ITEMS as SHARED_NAV_ITEMS,
  filterNavForRole,
  navForAnonymous,
  type NavItem,
  type UserRole,
  type Resource,
} from '@shimano/shared';
import { MobileNav } from './MobileNav';

/**
 * R14 §10 Bloque A — Navegacion global.
 *
 * - Server Component estatico (no hooks de cliente).
 * - Role-based: toma `visibleResources` por prop. El caller (p.ej.
 *   el layout root) lo resuelve consultando GET /permisos/for-role
 *   server-side.
 * - Si no hay visibleResources (anonimo o fetch fallo), solo muestra
 *   items con resource=null (Inicio).
 *
 * Replica el sidebar legacy de index.html, formalizado con gating
 * por capacidad en vez de hard-coded. La rules server-side siguen
 * siendo la unica fuente de verdad: esta nav es presentation-only.
 */
export const NAV_ITEMS: readonly NavItem[] = SHARED_NAV_ITEMS;

export interface NavigationProps {
  readonly visibleResources?: readonly Resource[] | null;
  readonly role?: UserRole | null;
}

export function Navigation(props: NavigationProps = {}) {
  const items =
    props.visibleResources === null || props.visibleResources === undefined
      ? navForAnonymous(NAV_ITEMS)
      : filterNavForRole(NAV_ITEMS, props.visibleResources);

  return (
    <>
      <nav
        aria-label="Principal"
        data-role={props.role ?? 'anonymous'}
        className="sv-nav-desktop"
        style={{
          display: 'flex',
          gap: '1rem',
          padding: '0.75rem 1rem',
          borderBottom: '1px solid #ddd',
          background: '#fafafa',
          flexWrap: 'wrap',
          alignItems: 'center',
        }}
      >
        {items.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            style={{ textDecoration: 'none', color: '#111' }}
          >
            {item.label}
          </Link>
        ))}
      </nav>
      <MobileNav items={items} />
    </>
  );
}
