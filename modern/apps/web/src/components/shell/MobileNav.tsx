/**
 * R24 P5.B — <ShellMobileNav> drawer lateral para mobile.
 *
 * Variante del drawer existente (R17 Frente E `MobileNav` en
 * `app/components/MobileNav.tsx`) pero integrada al shell: mismos
 * items con icono + secciones.
 *
 * Diferencia: este drawer es controlado por Header (open/close).
 * `app/components/MobileNav.tsx` sigue existiendo para los tests
 * preexistentes (`navigation.test.tsx`) y para la ruta pre-shell.
 */

'use client';

import Link from 'next/link';
import { useEffect, useRef, useCallback } from 'react';
import { usePathname } from 'next/navigation';
import {
  NAV_ITEMS as SHARED_NAV_ITEMS,
  filterNavForRole,
  navForAnonymous,
  type NavItem,
  type Resource,
  type UserRole,
} from '@shimano/shared';
import { colors, radius, shadow, spacing, typography } from '../../design-system/tokens';
import { CloseIcon } from './icons';
import { EXTRA_SHELL_ITEMS, groupNavBySections, iconForHref } from './nav-items';

export interface ShellMobileNavProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly visibleResources?: readonly Resource[] | null;
  readonly role?: UserRole | null;
}

export function ShellMobileNav({
  isOpen,
  onClose,
  visibleResources,
  role,
}: ShellMobileNavProps) {
  const pathname = usePathname() ?? '/';
  const firstLinkRef = useRef<HTMLAnchorElement | null>(null);

  const handleKey = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    },
    [onClose],
  );

  useEffect(() => {
    if (!isOpen) return;
    firstLinkRef.current?.focus();
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isOpen, handleKey]);

  if (!isOpen) return null;

  const base = [...SHARED_NAV_ITEMS, ...EXTRA_SHELL_ITEMS] as readonly NavItem[];
  const items =
    visibleResources === null || visibleResources === undefined
      ? navForAnonymous(base)
      : filterNavForRole(base, visibleResources);
  const sections = groupNavBySections(items);

  return (
    <div
      role="presentation"
      data-testid="shell-mobile-nav"
      style={{
        position: 'fixed',
        inset: 0,
        background: colors.overlay,
        zIndex: 1100,
        display: 'flex',
      }}
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Menu principal"
        data-role={role ?? 'anonymous'}
        style={{
          width: 300,
          maxWidth: '85%',
          height: '100%',
          background: colors.card,
          boxShadow: shadow.lg,
          padding: spacing['2xl'],
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: spacing.lg,
          borderTopRightRadius: radius.lg,
          borderBottomRightRadius: radius.lg,
          animation: 'svMobileNavSlide 300ms cubic-bezier(0.32, 0.72, 0, 1)',
        }}
      >
        <style>{`@keyframes svMobileNavSlide { from { transform: translateX(-100%); } to { transform: translateX(0); } }`}</style>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: spacing.lg,
          }}
        >
          <div style={{ fontSize: typography.sizes.lg, fontWeight: typography.weights.bold }}>
            Menu
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar menu"
            data-testid="shell-mobile-close"
            style={{
              background: 'transparent',
              border: 0,
              color: colors.textSecondary,
              cursor: 'pointer',
              padding: spacing.base,
            }}
          >
            <CloseIcon />
          </button>
        </div>

        <nav aria-label="Menu mobile" data-role={role ?? 'anonymous'}>
          {sections.map((section, sIdx) => (
            <div key={section.label} style={{ marginBottom: spacing.xl }}>
              <div
                style={{
                  fontSize: typography.sizes.xs,
                  color: colors.textSecondary,
                  fontWeight: typography.weights.semibold,
                  letterSpacing: typography.letterSpacing.wide,
                  textTransform: 'uppercase',
                  padding: `${spacing.sm} ${spacing.lg}`,
                }}
              >
                {section.label}
              </div>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {section.items.map((item, iIdx) => {
                  const isFirst = sIdx === 0 && iIdx === 0;
                  const isActive =
                    item.href === '/'
                      ? pathname === '/'
                      : pathname === item.href || pathname.startsWith(`${item.href}/`);
                  return (
                    <li key={item.href}>
                      <Link
                        ref={isFirst ? firstLinkRef : null}
                        href={item.href}
                        onClick={onClose}
                        aria-current={isActive ? 'page' : undefined}
                        data-testid={`shell-mobile-link-${item.href}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: spacing.lg,
                          padding: `${spacing.lg} ${spacing.lg}`,
                          borderRadius: radius.md,
                          color: isActive ? colors.primary : colors.text,
                          background: isActive ? 'rgba(73, 162, 218, 0.08)' : 'transparent',
                          textDecoration: 'none',
                          fontSize: typography.sizes.base,
                          fontWeight: isActive ? typography.weights.semibold : typography.weights.regular,
                        }}
                      >
                        <span aria-hidden>{iconForHref(item.href)}</span>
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
    </div>
  );
}
