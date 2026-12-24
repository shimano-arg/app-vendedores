import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Navigation } from './components/Navigation';
import { Providers } from './components/Providers';
import { SwRegister } from './components/SwRegister';
import { AppShellConditional } from '../src/components/shell/AppShellConditional';
import './globals.css';

/**
 * R24 P1.G — Footer con metadata de build para troubleshooting local.
 *
 * Expone env / sha / ring leyendo `NEXT_PUBLIC_*`. Fallback `unknown` si
 * no setea (dev sin build pipeline). data-testid="build-info" permite a
 * specs E2E validar el valor cuando corran contra un build real.
 */
function BuildInfoFooter() {
  const env = process.env.NEXT_PUBLIC_APP_ENV ?? 'unknown';
  const sha = process.env.NEXT_PUBLIC_BUILD_SHA ?? 'unknown';
  const ring = process.env.NEXT_PUBLIC_BUILD_RING ?? 'unknown';
  return (
    <div
      data-testid="build-info"
      aria-hidden="true"
      style={{
        position: 'fixed',
        bottom: 4,
        right: 8,
        color: '#8a8a8a',
        fontSize: 10,
        fontFamily: 'ui-monospace, Menlo, monospace',
        pointerEvents: 'none',
        zIndex: 10,
        background: 'rgba(255,255,255,0.6)',
        padding: '1px 4px',
        borderRadius: 2,
      }}
    >
      {env} · {sha} · {ring}
    </div>
  );
}

export const metadata: Metadata = {
  title: 'App Vendedores Shimano',
  description: 'PWA modernizada para vendedores Shimano Argentina',
  applicationName: 'Shimano Vendedores',
  manifest: '/manifest.json',
  robots: { index: false, follow: false },
  icons: {
    icon: [
      { url: '/icons/icon-192.svg', sizes: '192x192', type: 'image/svg+xml' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/icon-192.png', sizes: '192x192' }],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  themeColor: '#00A9E0',
};

/**
 * R24 P5.B — App Shell condicional.
 *
 * AppShellConditional detecta la ruta en el cliente:
 *   - Protected (`/pedidos`, `/clientes`, etc.) → monta `<AppShell>` con
 *     Sidebar + Header + main.
 *   - `/` (landing anonima) → render `legacyNav` (Navigation global
 *     horizontal) + children. Preserva navigation.spec / smoke.spec.
 *   - `/login`, `/offline` → sin chrome (form full-width).
 *
 * Nota: AppShell ya expone `<main id="main">` cuando se monta. En rutas
 * publicas (landing / login / offline), este layout renderiza su propio
 * `<main>` para preservar skip-link + structure.
 */
export default function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  return (
    <html lang="es-AR">
      <body>
        <a
          href="#main"
          className="sv-visually-hidden"
          style={{ position: 'absolute', left: '-999px' }}
        >
          Saltar al contenido principal
        </a>
        <Providers>
          <AppShellConditional legacyNav={<Navigation />}>
            {children}
          </AppShellConditional>
          <SwRegister />
          <BuildInfoFooter />
        </Providers>
      </body>
    </html>
  );
}
