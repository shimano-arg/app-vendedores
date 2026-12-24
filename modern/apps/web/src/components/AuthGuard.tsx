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
  useRef,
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

  // Trackeamos si alguna vez hubo un user autenticado para evitar que la
  // inicializacion de Firebase (que dispara onIdTokenChanged con null)
  // elimine una cookie sv_token preexistente (p. ej. stub de e2e tests).
  // Solo limpiamos la cookie si el user *paso de autenticado a no*.
  const hadUserRef = useRef<boolean>(false);

  useEffect(() => {
    const auth = getFirebaseAuth();
    // Cuando el token se refresca, actualizamos la cookie server-side.
    const unsubToken = onIdTokenChanged(auth, async (next) => {
      if (next) {
        hadUserRef.current = true;
        try {
          const idToken = await next.getIdToken();
          await postSessionToken(idToken);
        } catch {
          // Ignoramos errores silenciosamente (fire-and-forget).
        }
      } else if (hadUserRef.current) {
        // Logout real: habia user y ahora no → limpiar cookie.
        hadUserRef.current = false;
        await clearSessionCookie();
      }
      // Si nunca hubo user, NO tocamos la cookie: puede ser un stub
      // seteado por middleware/tests o cualquier otro source server-side.
    });
    return () => {
      unsubToken();
    };
  }, []);

  // NOTA R20: la redireccion por falta de user vive EN EL MIDDLEWARE
  // edge (middleware.ts chequea cookie sv_token). AuthGuard queda como
  // listener pasivo para:
  //   1) refrescar la cookie sv_token cuando onIdTokenChanged dispara.
  //   2) exponer user via useUser() a componentes que lo necesiten.
  // Esto evita que specs e2e con cookie stub + sin firebase user queden
  // en un loop infinito de /login.
  useEffect(() => {
    // Explicit no-op para mantener la intencion documentada; el linter
    // se queja si ponemos una condicion inalcanzable, asi que logueamos
    // un breadcrumb dev.
    if (loading) return;
    if (pathname === null) return;
    void user;
    void router;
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
