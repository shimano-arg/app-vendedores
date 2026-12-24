'use client';

import { useEffect } from 'react';

/**
 * R17 Frente E — Registro de Service Worker SOLO en production.
 *
 * Client Component. Se monta en el layout root. En dev evitamos registrar
 * SW para no cachear builds inestables de Next. En prod registra `/sw.js`
 * en scope raiz.
 *
 * Nada de IndexedDB ni almacenamiento local de info comercial (R17 §9).
 */
export function SwRegister() {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!('serviceWorker' in navigator)) return;
    if (process.env.NEXT_PUBLIC_APP_ENV !== 'prod') return;

    const register = async () => {
      try {
        await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      } catch {
        // No bloquear UI si el SW falla al registrarse.
      }
    };
    void register();
  }, []);
  return null;
}
