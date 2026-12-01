/**
 * R20 Frente A — Providers client-side.
 *
 * Envoltorio client-only del `AuthGuard` + context providers. El layout
 * root (server component) lo renderiza como wrapper para evitar hacer
 * el layout entero client ("use client" en layout rompe metadata/viewport).
 */

'use client';

import type { ReactNode } from 'react';
import { AuthGuard } from '../../src/components/AuthGuard';

export function Providers({ children }: { readonly children: ReactNode }) {
  return <AuthGuard>{children}</AuthGuard>;
}
