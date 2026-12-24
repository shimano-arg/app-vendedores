/**
 * R24 P5.B — <Sidebar> App Shell Shimano.
 *
 * Sidebar fijo desktop (hidden en <768px por CSS). Lista los 20+
 * modulos agrupados en secciones logicas, con icono SVG inline + label.
 * Marca el item activo con `aria-current="page"`.
 *
 * Mantiene la fuente de verdad en `@shimano/shared/NAV_ITEMS` +
 * `EXTRA_SHELL_ITEMS` local. El filtrado por rol es server-side en el
 * caller (se pasa `visibleResources`).
 */

'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  NAV_ITEMS as SHARED_NAV_ITEMS,
  filterNavForRole,
  navForAnonymous,
  type NavItem,
  type Resource,
  type UserRole,
} from '@shimano/shared';
import { colors, radius, spacing, typography } from '../../design-system/tokens';
import { EXTRA_SHELL_ITEMS, groupNavBySections, iconForHref } from './nav-items';

export interface SidebarProps {
  readonly visibleResources?: readonly Resource[] | null;
  readonly role?: UserRole | null;
}

export function Sidebar({ visibleResources, role }: SidebarProps) {
  const pathname = usePathname() ?? '/';

  const base = [...SHARED_NAV_ITEMS, ...EXTRA_SHELL_ITEMS] as readonly NavItem[];
  const items =
    visibleResources === null || visibleResources === undefined
      ? navForAnonymous(base)
      : filterNavForRole(base, visibleResources);

  const sections = groupNavBySections(items);

  return (
    <aside
      className="sv-shell-sidebar"
      data-testid="app-sidebar"
      data-role={role ?? 'anonymous'}
      aria-label="Menu lateral"
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.lg,
          padding: `${spacing.lg} ${spacing.base}`,
          marginBottom: spacing.xl,
        }}
      >
        <div
          aria-hidden
          style={{
            width: 32,
            height: 32,
            borderRadius: radius.sm,
            background: colors.primary,
            color: '#fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontWeight: typography.weights.bold,
            fontSize: typography.sizes.md,
          }}
        >
          S
        </div>
        <div>
          <div
            style={{
              fontSize: typography.sizes.md,
              fontWeight: typography.weights.bold,
              letterSpacing: typography.letterSpacing.tight,
            }}
          >
            Shimano
          </div>
          <div style={{ fontSize: typography.sizes.sm, color: colors.textSecondary }}>
            Vendedores
          </div>
        </div>
      </div>

      <nav aria-label="Principal" data-role={role ?? 'anonymous'}>
        {sections.map((section) => (
          <div key={section.label} style={{ marginBottom: spacing.xl }}>
            <div
              style={{
                fontSize: typography.sizes.xs,
                color: colors.textSecondary,
                fontWeight: typography.weights.semibold,
                letterSpacing: typography.letterSpacing.wide,
                textTransform: 'uppercase',
                padding: `${spacing.base} ${spacing.lg}`,
              }}
            >
              {section.label}
            </div>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {section.items.map((item) => {
                const isActive =
                  item.href === '/'
                    ? pathname === '/'
                    : pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={isActive ? 'page' : undefined}
                      data-testid={`sidebar-link-${item.href}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: spacing.lg,
                        padding: `${spacing.lg} ${spacing.lg}`,
                        margin: `${spacing.xs} 0`,
                        borderRadius: radius.md,
                        color: isActive ? colors.primary : colors.text,
                        background: isActive ? 'rgba(73, 162, 218, 0.08)' : 'transparent',
                        textDecoration: 'none',
                        fontSize: typography.sizes.base,
                        fontWeight: isActive ? typography.weights.semibold : typography.weights.regular,
                      }}
                    >
                      <span aria-hidden style={{ display: 'inline-flex', width: 18, height: 18 }}>
                        {iconForHref(item.href)}
                      </span>
                      {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </aside>
  );
}
