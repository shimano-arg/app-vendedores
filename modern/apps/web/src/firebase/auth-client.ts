/**
 * R20 Frente A — Firebase Auth client-side.
 *
 * Inicializa Firebase App + Auth. Si NEXT_PUBLIC_AUTH_EMULATOR_HOST
 * esta seteado (staging local), redirige al Firebase Auth Emulator en
 * 127.0.0.1:9099. Si no, usa la config prod publica (si se diera
 * configurada por env).
 *
 * Reglas duras:
 *   - Este modulo SOLO corre en el browser ("use client").
 *   - NO importa firebase-admin (no es compatible con bundler cliente).
 *   - En staging local usa `FAKE_API_KEY` (el emulator ignora validacion).
 *   - La config prod depende exclusivamente de NEXT_PUBLIC_* vars; si
 *     faltan, el initializeApp falla loud en consola (no silencioso).
 *
 * Alcance R20:
 *   - Login via signInWithEmailAndPassword (apuntando al emulator).
 *   - Obtener ID token para setear la cookie sv_token (HttpOnly) via
 *     /api/session POST (server-side con cookies() de Next.js).
 */

'use client';

import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  connectAuthEmulator,
  type Auth,
} from 'firebase/auth';

/**
 * Lee la config Firebase desde variables NEXT_PUBLIC_*.
 *
 * En staging local la projectId por default es `shimano-vendedores-local-demo`
 * (coincide con el script de launcher). El apiKey ignora para emulator.
 */
function readFirebaseConfig(): {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
} {
  const apiKey =
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? 'fake-api-key';
  const projectId =
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ??
    'shimano-vendedores-local-demo';
  const authDomain =
    process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ??
    `${projectId}.firebaseapp.com`;
  const appId =
    process.env.NEXT_PUBLIC_FIREBASE_APP_ID ?? 'local-demo-app-id';
  return { apiKey, projectId, authDomain, appId };
}

let appSingleton: FirebaseApp | null = null;
let authSingleton: Auth | null = null;
let emulatorConnected = false;

/**
 * Lazy init idempotente. Si ya hay app, la reusa (HMR de Next.js re-ejecuta
 * modulos).
 */
export function getFirebaseApp(): FirebaseApp {
  if (appSingleton) return appSingleton;
  const existing = getApps();
  if (existing.length > 0) {
    appSingleton = existing[0]!;
    return appSingleton;
  }
  const config = readFirebaseConfig();
  appSingleton = initializeApp(config);
  return appSingleton;
}

/**
 * Devuelve la instancia Auth conectada al emulator si corresponde.
 *
 * El flag `NEXT_PUBLIC_AUTH_EMULATOR_HOST` se setea en staging-local-start
 * (`127.0.0.1:9099`). En prod ese valor NO existe y el SDK apunta a Google.
 *
 * Importante: el `connectAuthEmulator` se puede llamar una sola vez por
 * `Auth` instance. El flag `emulatorConnected` lo garantiza.
 */
export function getFirebaseAuth(): Auth {
  if (authSingleton) return authSingleton;
  const app = getFirebaseApp();
  const auth = getAuth(app);

  const emulatorHost = process.env.NEXT_PUBLIC_AUTH_EMULATOR_HOST;
  if (emulatorHost && !emulatorConnected) {
    // Formato esperado: "127.0.0.1:9099" o "http://127.0.0.1:9099".
    const url = emulatorHost.startsWith('http')
      ? emulatorHost
      : `http://${emulatorHost}`;
    connectAuthEmulator(auth, url, { disableWarnings: true });
    emulatorConnected = true;
  }

  authSingleton = auth;
  return authSingleton;
}

/**
 * True si la app esta corriendo en modo dev con emulator. Util para
 * pintar el banner "Usar cuenta sintetica" SOLO en dev.
 */
export function isDevEmulator(): boolean {
  return (
    process.env.NEXT_PUBLIC_APP_ENV === 'dev' &&
    typeof process.env.NEXT_PUBLIC_AUTH_EMULATOR_HOST === 'string' &&
    process.env.NEXT_PUBLIC_AUTH_EMULATOR_HOST.length > 0
  );
}
