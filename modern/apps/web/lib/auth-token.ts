import { cookies } from 'next/headers';

/**
 * Obtiene el token Bearer desde la cookie HttpOnly `sv_token` si existe.
 *
 * En el scaffold NO hay flow de login real (ver api-client.ts). Este helper
 * centraliza la lectura para que Server Components y Server Actions no
 * dupliquen el `cookies().get('sv_token')?.value`.
 *
 * En prod, /api/session escribira la cookie post-login con firebase-admin.
 */
export async function getAuthToken(): Promise<string | undefined> {
  // Next.js 16: cookies() es async en Server Actions para evitar bugs en
  // build time; aqui simplemente delegamos.
  const store = await cookies();
  return store.get('sv_token')?.value;
}
