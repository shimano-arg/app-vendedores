// @ts-check
/**
 * R12 §3 (2026-11-30) — Config Firebase para ambiente PRODUCTIVO.
 *
 * Project real: `app-vendedores-shimano`.
 * Hosting primario: `shimano-arg.github.io` (GitHub Pages).
 *
 * Valores publicos (apiKey + authDomain + projectId + appId + measurementId):
 * son identificadores publicos del cliente Firebase Web; NO son secretos. La
 * proteccion efectiva la dan Firestore Security Rules + App Check (reCAPTCHA v3)
 * + Authorized domains de Firebase Auth. Documentacion oficial: https://firebase.google.com/docs/projects/api-keys
 *
 * NO EDITAR estos valores sin autorizacion explicita y validacion de impacto
 * en los dominios autorizados en Firebase Console (`app-vendedores-shimano`).
 *
 * El consumer unico es `scripts/pages/build-pages-site.mjs` cuando
 * `BUILD_ENV=prod`. Nunca se importa directamente desde `index.html` ni desde
 * el bundle: el build emite `firebase-config-active.js` con una copia de este
 * objeto como `window.__FIREBASE_CONFIG__`.
 *
 * Ver tambien: `src/config/firebase.config.staging.js`.
 */
export const PROD_CONFIG = Object.freeze({
  env: 'prod',
  apiKey: 'AIzaSyAU9WhHZK6MQ01VJpdj-ZwGDRfjH6HEAFM',
  authDomain: 'app-vendedores-shimano.firebaseapp.com',
  projectId: 'app-vendedores-shimano',
  storageBucket: 'app-vendedores-shimano.firebasestorage.app',
  messagingSenderId: '746111030735',
  appId: '1:746111030735:web:1d1cd24bc5a6bbe171eeba',
  // App Check (publico, keyed por dominio shimano-arg.github.io).
  appCheckSiteKey: '6Ld7ghktAAAAALHkv0-D3YFHqMiq_6zMD3yXsci-',
});

/**
 * Hostnames aceptados para servir con el config PROD. Si el bundle arranca en
 * un hostname que no esta en esta lista, el guard runtime loguea un warning
 * (no hard-fail: preview channels y dev locales deben seguir funcionando).
 */
export const PROD_HOSTNAMES = Object.freeze([
  'shimano-arg.github.io',
  'app-vendedores-shimano.web.app',
  'app-vendedores-shimano.firebaseapp.com',
]);

export default PROD_CONFIG;
