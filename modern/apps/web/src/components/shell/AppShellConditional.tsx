/**
 * R24 P5.B — Wrapper que decide si renderizar el AppShell o pasar
 * los children con la `<Navigation />` legacy.
 *
 * Reglas (side-effect-free, solo mira pathname):
 *   - Protected routes → <AppShell> con Sidebar+Header+main (el shell
 *     renderiza su propio `<main id="main">`).
 *   - `/` (landing anonima) → Navigation legacy + <main id="main">.
 *     Preserva navigation.spec + smoke.spec.
 *   - `/login`, `/offline`, `/404` → solo <main id="main"> sin chrome.
 *
 * `visibleResources` / `role` va como `null` por ahora: el sidebar
 * cae a `navForAnonymous` (solo items con resource=null). Los
 * modulos que requieren permiso se gatean server-side en los
 * handlers API (defense-in-depth). Resolver permisos reales queda
 * para un bloque futuro (fetch desde layout server).
 */

'use client';

import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { AppShell } from './AppShell';

const NO_CHROME_PATHS = new Set<string>(['/login', '/offline', '/not-found', '/404']);
const LEGACY_NAV_PATHS = new Set<string>(['/']);

export interface AppShellConditionalProps {
  readonly children: ReactNode;
  readonly legacyNav: ReactNode;
}

export function AppShellConditional({ children, legacyNav }: AppShellConditionalProps) {
  const pathname = usePathname();

  if (pathname && NO_CHROME_PATHS.has(pathname)) {
    return <main id="main">{children}</main>;
  }
  if (pathname && LEGACY_NAV_PATHS.has(pathname)) {
    return (
      <>
        {legacyNav}
        <main id="main">{children}</main>
      </>
    );
  }
  return <AppShell>{children}</AppShell>;
}
