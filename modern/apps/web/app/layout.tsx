import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Navigation } from './components/Navigation';
import { Providers } from './components/Providers';
import { SwRegister } from './components/SwRegister';
import './globals.css';

export const metadata: Metadata = {
  title: 'App Vendedores Shimano',
  description: 'PWA modernizada para vendedores Shimano Argentina',
  applicationName: 'Shimano Vendedores',
  manifest: '/manifest.json',
  robots: { index: false, follow: false },
  icons: {
    icon: [{ url: '/icons/icon-192.svg', sizes: '192x192', type: 'image/svg+xml' }],
    apple: [{ url: '/icons/icon-192.svg', sizes: '192x192' }],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  themeColor: '#000000',
};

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
          <Navigation />
          <main id="main">{children}</main>
          <SwRegister />
        </Providers>
      </body>
    </html>
  );
}
