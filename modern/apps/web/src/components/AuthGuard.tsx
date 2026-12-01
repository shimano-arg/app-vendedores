/**
 * R20 Frente A — AuthGuard client-side.
 *
 * Usa onAuthStateChanged del cliente Firebase Auth para:
 *   1. Determinar si el usuario esta autenticado.
 *   2. Mantener un contexto React con { user, loading }.
 *   3. (Opcional) Redirigir a /login si no hay user y el path es protegido.
 *
 * NO sustituye el gating server-side (middleware.ts lee cookie sv_token).
 * Es defense-in-depth: refresca el token idToken al vencerse y lo
 * renueva via /api/session (POST) para que el middleware siga aceptando
 * la cookie.
 *
 * Reglas:
 *   - NO imprime el idToken en consola ni DOM.
 *   - NO persiste password ni refreshToken en localStorage (Firebase lo
 *     hace en IndexedDB con su propio mecanismo).
 */

'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { User } from 'firebase/auth';
import { onAuthStateChanged, onIdTokenChanged } from 'firebase/auth';
import { usePathname, useRouter } from 'next/navigation';
import { getFirebaseAuth } from '../firebase/auth-client';

interface AuthState {
  readonly user: User | null;
  readonly loading: boolean;
}

const AuthContext = createContext<AuthState>({ user: null, loading: true });

/**
 * Rutas publicas (no requieren user). El resto del app, si no hay user,
 * cae a /login?next=<path>.
 */
const PUBLIC_PATHS = new Set<string>(['/login', '/offline']);

function isPublic(pathname: string): boolean {
  if (PUBLIC_PATHS.has(pathname)) return true;
  // Rutas ayudantes de Next.js
  if (pathname.startsWith('/_next')) return true;
  if (pathname === '/manifest.json') return true;
  return false;
}

/**
 * Posta el idToken al endpoint /api/session para que setee la cookie
 * HttpOnly sv_token. Si falla, logueamos y continuamos (el usuario
 * seguira autenticado client-side pero el middleware server lo
 * rechazara si no hay cookie).
 *
 * NO retorna el token al caller; nunca va a consola.
 */
async function postSessionToken(idToken: string): Promise<boolean> {
  try {
    const res = await fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
      credentials: 'include',
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Posta un DELETE a /api/session para limpiar la cookie sv_token.
 * Se llama en logout o cuando el usuario deja de estar autenticado.
 */
async function clearSessionCookie(): Promise<void> {
  try {
    await fetch('/api/session', {
      method: 'DELETE',
      credentials: 'include',
    });
  } catch {
    // Fire and forget.
  }
}

export interface AuthGuardProps {
  readonly children: ReactNode;
}

/**
 * Provider + guard. Monta la escucha onAuthStateChanged y expone el
 * contexto. Si la ruta no es publica y no hay user (post-loading),
 * redirige a /login.
 */
export function AuthGuard({ children }: AuthGuardProps) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    const auth = getFirebaseAuth();
    const unsubAuth = onAuthStateChanged(auth, (next) => {
      setUser(next);
      setLoading(false);
    });
    return () => {
      unsubAuth();
    };
  }, []);

  useEffect(() => {
    const auth = getFirebaseAuth();
    // Cuando el token se refresca, actualizamos la cookie server-side.
    const unsubToken = onIdTokenChanged(auth, async (next) => {
      if (next) {
        try {
          const idToken = await next.getIdToken();
          await postSessionToken(idToken);
        } catch {
          // Ignoramos errores silenciosamente (fire-and-forget).
        }
      } else {
        await clearSessionCookie();
      }
    });
    return () => {
      unsubToken();
    };
  }, []);

  useEffect(() => {
    if (loading) return;
    if (pathname === null) return;
    if (user) return;
    if (isPublic(pathname)) return;
    // No user, ruta protegida → redirect.
    const next = encodeURIComponent(pathname);
    router.replace(`/login?next=${next}`);
  }, [loading, user, pathname, router]);

  const value = useMemo<AuthState>(
    () => ({ user, loading }),
    [user, loading],
  );

  return (
    <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
  );
}

/**
 * Hook: devuelve { user, loading } del contexto.
 */
export function useUser(): AuthState {
  return useContext(AuthContext);
}

/**
 * Logout helper. Usa en botones de logout.
 */
export function useLogout(): () => Promise<void> {
  return useCallback(async () => {
    const auth = getFirebaseAuth();
    await auth.signOut();
    await clearSessionCookie();
  }, []);
}
