// @ts-check
/**
 * R12 §3 (2026-11-30) — Config Firebase para ambiente STAGING AISLADO.
 *
 * Project real: `app-vendedores-staging` (separado de prod, Spark tier).
 * Hosting target: `app2-staging` → `app-legacy-staging.web.app`.
 *
 * Valores tomados de `frontend-new/.env.staging` (commit b77dfe8d, F3 D-03).
 * Son identificadores publicos del cliente Firebase Web, no secretos. La
 * proteccion efectiva la dan Firestore Security Rules + App Check (si esta
 * configurado en el project staging) + Authorized domains de Firebase Auth.
 *
 * El consumer unico es `scripts/pages/build-pages-site.mjs` cuando
 * `BUILD_ENV=staging`. Nunca se importa directamente desde `index.html` ni
 * desde el bundle: el build emite `firebase-config-active.js` con una copia
 * de este objeto como `window.__FIREBASE_CONFIG__`.
 *
 * Ver tambien: `src/config/firebase.config.prod.js`.
 */
export const STAGING_CONFIG = Object.freeze({
  env: 'staging',
  apiKey: 'AIzaSyAftgwSB-92fHh9hw2SYHOTc1yDnt2OXUU',
  authDomain: 'app-vendedores-staging.firebaseapp.com',
  projectId: 'app-vendedores-staging',
  storageBucket: 'app-vendedores-staging.firebasestorage.app',
  messagingSenderId: '60275089405',
  appId: '1:60275089405:web:6204a13276e7593f690394',
  measurementId: 'G-G3BJMEQ31R',
  // App Check: por ahora sin site key explicita en staging. El bootstrap
  // omite la activacion de App Check si no esta definido. Esto es intencional
  // para que el staging pueda correr sin reCAPTCHA v3 adicional; prod lo
  // sigue usando con su propia site key.
  appCheckSiteKey: null,
});

/**
 * Hostnames aceptados para servir con el config STAGING. Si el bundle arranca
 * en un hostname que no esta en esta lista con un config staging, el guard
 * runtime refuses to boot (hard-fail) — proteccion para que el bundle staging
 * jamas se sirva desde `shimano-arg.github.io`.
 */
export const STAGING_HOSTNAMES = Object.freeze([
  'app-legacy-staging.web.app',
  'app-vendedores-staging.web.app',
  'app-vendedores-staging.firebaseapp.com',
  // localhost para verificacion manual via `firebase serve`.
  'localhost',
  '127.0.0.1',
]);

export default STAGING_CONFIG;
