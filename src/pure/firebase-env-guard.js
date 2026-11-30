// @ts-check
/**
 * R12 §3 (2026-11-30) — Guard anti-cross-environment para `firebaseConfig`.
 *
 * Verifica consistencia (hostname, projectId) entre el config inyectado por el
 * build (window.__FIREBASE_CONFIG__) y el hostname desde el que se sirve el
 * bundle. Si el hostname pertenece a staging pero el config apunta a prod,
 * refuses to boot (throw) — asi se evita exactamente el hallazgo R11 §6:
 * bundle con projectId prod servido desde app-legacy-staging.web.app.
 *
 * NO toca produccion: en hostname prod, la ausencia de config o un config con
 * projectId que no matchea solo loguea un warning (para no romper previews o
 * deploys que todavia no hayan pasado el build nuevo).
 *
 * @typedef {Object} FirebaseConfigLike
 * @property {string} env            - 'prod' | 'staging'
 * @property {string} apiKey
 * @property {string} authDomain
 * @property {string} projectId
 * @property {string} storageBucket
 * @property {string} messagingSenderId
 * @property {string} appId
 * @property {string} [measurementId]
 * @property {string|null} [appCheckSiteKey]
 */

export const PROD_PROJECT_ID = 'app-vendedores-shimano';
export const STAGING_PROJECT_ID = 'app-vendedores-staging';

/**
 * Hostnames donde SOLO puede correr el config prod. Si ven staging projectId
 * emitimos warning (no hard-fail: puede ser un preview channel legitimo).
 */
export const PROD_HOSTNAMES = Object.freeze([
  'shimano-arg.github.io',
  'app-vendedores-shimano.web.app',
  'app-vendedores-shimano.firebaseapp.com',
]);

/**
 * Hostnames donde SOLO puede correr el config staging. Si ven prod projectId
 * refusemos to boot (hard-fail): es exactamente el bug R11 §6.
 */
export const STAGING_HOSTNAMES = Object.freeze([
  'app-legacy-staging.web.app',
  'app-vendedores-staging.web.app',
  'app-vendedores-staging.firebaseapp.com',
]);

/**
 * Hostnames donde cualquier config es aceptable (dev local, pruebas).
 */
export const DEV_HOSTNAMES = Object.freeze(['localhost', '127.0.0.1', '']);

/**
 * @typedef {Object} GuardResult
 * @property {'ok'|'warn'|'fail'} verdict
 * @property {string} reason
 * @property {string} hostname
 * @property {string} projectId
 */

/**
 * Clasifica un hostname segun ambiente conocido.
 * @param {string} hostname
 * @returns {'prod'|'staging'|'dev'|'unknown'}
 */
export function classifyHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (PROD_HOSTNAMES.includes(h)) return 'prod';
  if (STAGING_HOSTNAMES.includes(h)) return 'staging';
  if (DEV_HOSTNAMES.includes(h)) return 'dev';
  return 'unknown';
}

/**
 * Chequea coherencia hostname vs config. No tira; devuelve verdict.
 *
 * Reglas (R13 §3 ampliado: AMBOS cruces entre entornos desplegados = fail):
 *   - hostname staging + projectId prod    → 'fail' (bug R11 §6).
 *   - hostname staging + projectId staging → 'ok'.
 *   - hostname staging + projectId unknown → 'fail'.
 *   - hostname prod    + projectId prod    → 'ok'.
 *   - hostname prod    + projectId staging → 'fail' (R13 §3 — antes warn).
 *   - hostname prod    + projectId unknown → 'fail' (R13 §3 — antes warn).
 *   - hostname dev     + projectId staging → 'ok' (dev contra staging autorizado).
 *   - hostname dev     + projectId prod    → 'warn' (dev local debug; log explicito).
 *   - hostname dev     + projectId unknown → 'warn' (preview o custom).
 *   - hostname unknown + cualquier config  → 'warn' (preview channels no catalogados).
 *   - config faltante o sin projectId      → 'fail'.
 *
 * @param {{ hostname: string, projectId?: string|null }} input
 * @returns {GuardResult}
 */
export function evaluateFirebaseEnvGuard(input) {
  const hostname = String(input?.hostname || '').toLowerCase();
  const projectId = input?.projectId ? String(input.projectId) : '';
  if (!projectId) {
    return {
      verdict: 'fail',
      reason: 'firebase-config-missing-or-no-projectId',
      hostname,
      projectId: '',
    };
  }
  const hostEnv = classifyHostname(hostname);
  const configEnv =
    projectId === PROD_PROJECT_ID
      ? 'prod'
      : projectId === STAGING_PROJECT_ID
        ? 'staging'
        : 'unknown';

  // R11 §6 bug: staging URL servido con projectId prod (ya existia).
  if (hostEnv === 'staging' && configEnv === 'prod') {
    return {
      verdict: 'fail',
      reason: 'staging-hostname-with-prod-projectId',
      hostname,
      projectId,
    };
  }
  // R13 §3: prod URL con projectId staging tambien debe ser fail (antes warn).
  if (hostEnv === 'prod' && configEnv === 'staging') {
    return {
      verdict: 'fail',
      reason: 'prod-hostname-with-staging-projectId',
      hostname,
      projectId,
    };
  }
  // R13 §3: prod URL con projectId no catalogado tambien fail. El bundle
  // productivo DEBE tener un projectId conocido; permitir unknown en prod
  // significaria aceptar cualquier config inyectado.
  if (hostEnv === 'prod' && configEnv === 'unknown') {
    return {
      verdict: 'fail',
      reason: 'prod-hostname-with-unknown-projectId',
      hostname,
      projectId,
    };
  }
  if (hostEnv === 'staging' && configEnv === 'unknown') {
    return {
      verdict: 'fail',
      reason: 'staging-hostname-with-unknown-projectId',
      hostname,
      projectId,
    };
  }
  // R13 §3: dev + prod projectId = warn (dev local debug legitimate).
  if (hostEnv === 'dev' && configEnv === 'prod') {
    return {
      verdict: 'warn',
      reason: 'dev-hostname-with-prod-projectId',
      hostname,
      projectId,
    };
  }
  // R13 §3: dev + unknown = warn (custom / preview sin catalogar).
  if (hostEnv === 'dev' && configEnv === 'unknown') {
    return {
      verdict: 'warn',
      reason: 'dev-hostname-with-unknown-projectId',
      hostname,
      projectId,
    };
  }
  // R13 §3: hostname unknown (preview channels dinamicos, dominios custom
  // nuevos) + cualquier config conocido = warn (preserva flexibilidad; log).
  if (hostEnv === 'unknown') {
    return {
      verdict: 'warn',
      reason: 'unknown-hostname-' + configEnv,
      hostname,
      projectId,
    };
  }
  return {
    verdict: 'ok',
    reason: 'host-and-config-match',
    hostname,
    projectId,
  };
}

/**
 * Aplica el guard; en caso de 'fail' lanza Error. Devuelve el resultado para
 * logging estructurado.
 *
 * @param {{ hostname: string, projectId?: string|null }} input
 * @param {{ onWarn?: (msg: string) => void }} [opts]
 * @returns {GuardResult}
 */
export function enforceFirebaseEnvGuard(input, opts) {
  const result = evaluateFirebaseEnvGuard(input);
  if (result.verdict === 'fail') {
    throw new Error(
      `[GUARD] firebase env mismatch: ${result.reason} ` +
        `(hostname=${result.hostname}, projectId=${result.projectId || '<none>'}). ` +
        `Refusing to boot. Ver R12 §3.`
    );
  }
  if (result.verdict === 'warn' && opts?.onWarn) {
    opts.onWarn(
      `[GUARD] firebase env warning: ${result.reason} ` +
        `(hostname=${result.hostname}, projectId=${result.projectId}).`
    );
  }
  return result;
}
