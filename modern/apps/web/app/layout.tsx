import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Navigation } from './components/Navigation';
import './globals.css';

export const metadata: Metadata = {
  title: 'App Vendedores Shimano',
  description: 'PWA modernizada para vendedores Shimano Argentina',
  applicationName: 'Shimano Vendedores',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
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
        <Navigation />
        <main>{children}</main>
      </body>
    </html>
  );
}
