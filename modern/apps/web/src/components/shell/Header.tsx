/**
 * R24 P5.B — <Header> App Shell Shimano.
 *
 * Barra superior con:
 *  - trigger de mobile nav (en <768px; CSS lo oculta en desktop),
 *  - titulo de la pantalla (derivado del pathname o pasado por prop),
 *  - area para badges / notifications,
 *  - UserMenu (avatar + email + logout).
 */

'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useMemo, useState, useCallback, type ReactNode } from 'react';
import {
  NAV_ITEMS as SHARED_NAV_ITEMS,
  type NavItem,
  type Resource,
  type UserRole,
} from '@shimano/shared';
import { colors, radius, spacing, typography } from '../../design-system/tokens';
import { BellIcon, MenuIcon } from './icons';
import { UserMenu } from './UserMenu';
import { ShellMobileNav } from './MobileNav';
import { EXTRA_SHELL_ITEMS } from './nav-items';

export interface HeaderProps {
  readonly title?: ReactNode;
  readonly visibleResources?: readonly Resource[] | null;
  readonly role?: UserRole | null;
  readonly notificationBadgeCount?: number;
}

function titleFromPath(pathname: string, items: readonly NavItem[]): string {
  if (pathname === '/') return 'Inicio';
  // Match longest prefix.
  const sorted = [...items].sort((a, b) => b.href.length - a.href.length);
  for (const i of sorted) {
    if (i.href === '/') continue;
    if (pathname === i.href || pathname.startsWith(`${i.href}/`)) return i.label;
  }
  // Capitalize fallback: "/stock-asignado" → "Stock asignado"
  const seg = pathname.split('/').filter(Boolean)[0] ?? '';
  return seg
    ? seg.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    : 'App Vendedores';
}

export function Header({
  title,
  visibleResources,
  role,
  notificationBadgeCount,
}: HeaderProps) {
  const pathname = usePathname() ?? '/';
  const [mobileOpen, setMobileOpen] = useState(false);
  const openMobile = useCallback(() => setMobileOpen(true), []);
  const closeMobile = useCallback(() => setMobileOpen(false), []);

  const allItems = useMemo(
    () => [...SHARED_NAV_ITEMS, ...EXTRA_SHELL_ITEMS],
    [],
  );

  const resolvedTitle = title ?? titleFromPath(pathname, allItems);

  return (
    <>
      <header className="sv-shell-header" data-testid="app-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.lg }}>
          <button
            type="button"
            className="sv-nav-drawer-toggle"
            aria-label="Abrir menu"
            aria-expanded={mobileOpen}
            data-testid="header-mobile-menu"
            onClick={openMobile}
            style={{
              background: 'transparent',
              border: 0,
              color: colors.text,
              cursor: 'pointer',
              padding: spacing.base,
              borderRadius: radius.sm,
            }}
          >
            <MenuIcon />
          </button>
          <div
            data-testid="header-title"
            role="presentation"
            style={{
              margin: 0,
              fontSize: typography.sizes.lg,
              fontWeight: typography.weights.bold,
              letterSpacing: typography.letterSpacing.tight,
              color: colors.text,
            }}
          >
            {resolvedTitle}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.lg }}>
          <Link
            href="/notifications"
            aria-label={
              notificationBadgeCount && notificationBadgeCount > 0
                ? `Notificaciones (${notificationBadgeCount} sin leer)`
                : 'Notificaciones'
            }
            data-testid="header-notifications"
            style={{
              position: 'relative',
              color: colors.text,
              padding: spacing.base,
              borderRadius: radius.sm,
              textDecoration: 'none',
              display: 'inline-flex',
            }}
          >
            <BellIcon />
            {notificationBadgeCount && notificationBadgeCount > 0 ? (
              <span
                data-testid="header-notifications-badge"
                aria-hidden
                style={{
                  position: 'absolute',
                  top: 2,
                  right: 2,
                  background: colors.danger,
                  color: '#fff',
                  fontSize: 10,
                  fontWeight: typography.weights.bold,
                  minWidth: 16,
                  height: 16,
                  borderRadius: '50%',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '0 4px',
                  lineHeight: 1,
                }}
              >
                {notificationBadgeCount > 99 ? '99+' : notificationBadgeCount}
              </span>
            ) : null}
          </Link>

          <UserMenu />
        </div>
      </header>
      <ShellMobileNav
        isOpen={mobileOpen}
        onClose={closeMobile}
        visibleResources={visibleResources}
        role={role}
      />
    </>
  );
}
