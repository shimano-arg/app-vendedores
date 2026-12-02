/**
 * R24 P5.B — <AppShell> contenedor general del look Apple Shimano.
 *
 * Grid layout:
 *   - aside (sidebar) + header + main
 *   - mobile (<768px): esconde sidebar, main full-width, header
 *     condensado, drawer para el menu (via Header → ShellMobileNav).
 *
 * Reglas:
 *   - El shell NO fetchea datos. Recibe `visibleResources` + `role`
 *     como props del Server Component que lo instancia. Si no se
 *     pasan, cae a navForAnonymous (defense-in-depth).
 *   - Solo envuelve a `children`. Los modulos siguen renderizando
 *     exactamente igual que antes (R24 P5.C/D/E).
 */

'use client';

import type { ReactNode } from 'react';
import type { Resource, UserRole } from '@shimano/shared';
import { Sidebar } from './Sidebar';
import { Header } from './Header';

export interface AppShellProps {
  readonly children: ReactNode;
  readonly visibleResources?: readonly Resource[] | null;
  readonly role?: UserRole | null;
  readonly pageTitle?: ReactNode;
  readonly notificationBadgeCount?: number;
}

export function AppShell({
  children,
  visibleResources,
  role,
  pageTitle,
  notificationBadgeCount,
}: AppShellProps) {
  return (
    <div className="sv-shell" data-testid="app-shell">
      <Sidebar visibleResources={visibleResources} role={role} />
      <Header
        title={pageTitle}
        visibleResources={visibleResources}
        role={role}
        notificationBadgeCount={notificationBadgeCount}
      />
      <main id="main" className="sv-shell-main" data-testid="app-main">
        {children}
      </main>
    </div>
  );
}
