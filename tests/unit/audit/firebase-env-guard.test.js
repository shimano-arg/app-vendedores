// @ts-check
/**
 * R12 §3 (2026-11-30) — tests unitarios del guard anti-cross-environment.
 *
 * Valida que:
 *  - hostname staging + projectId prod: FAIL (el bug a prevenir).
 *  - hostname staging + projectId staging: OK.
 *  - hostname prod + projectId staging: WARN (misdeploy, no crash user).
 *  - hostname prod + projectId prod: OK.
 *  - hostname dev/unknown: OK (no juzgar entornos no catalogados).
 *  - config faltante: FAIL.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  classifyHostname,
  DEV_HOSTNAMES,
  enforceFirebaseEnvGuard,
  evaluateFirebaseEnvGuard,
  PROD_HOSTNAMES,
  PROD_PROJECT_ID,
  STAGING_HOSTNAMES,
  STAGING_PROJECT_ID,
} from '../../../src/pure/firebase-env-guard.js';

describe('R12 §3 — classifyHostname', () => {
  it('reconoce hostnames prod', () => {
    for (const h of PROD_HOSTNAMES) expect(classifyHostname(h)).toBe('prod');
  });
  it('reconoce hostnames staging', () => {
    for (const h of STAGING_HOSTNAMES) expect(classifyHostname(h)).toBe('staging');
  });
  it('reconoce hostnames dev', () => {
    for (const h of DEV_HOSTNAMES) expect(classifyHostname(h)).toBe('dev');
  });
  it('clasifica desconocidos como "unknown"', () => {
    expect(classifyHostname('attacker.example.com')).toBe('unknown');
    expect(classifyHostname('ngrok.io')).toBe('unknown');
  });
  it('es case-insensitive', () => {
    expect(classifyHostname('SHIMANO-ARG.GITHUB.IO')).toBe('prod');
    expect(classifyHostname('App-Legacy-Staging.Web.App')).toBe('staging');
  });
  it('maneja null/undefined/vacio sin crashear', () => {
    expect(classifyHostname('')).toBe('dev');
    // @ts-expect-error
    expect(classifyHostname(null)).toBe('dev');
    // @ts-expect-error
    expect(classifyHostname(undefined)).toBe('dev');
  });
});

describe('R12 §3 — evaluateFirebaseEnvGuard: casos felices', () => {
  it('OK: prod host + prod projectId', () => {
    const r = evaluateFirebaseEnvGuard({
      hostname: 'shimano-arg.github.io',
      projectId: PROD_PROJECT_ID,
    });
    expect(r.verdict).toBe('ok');
    expect(r.reason).toBe('host-and-config-match');
  });
  it('OK: staging host + staging projectId', () => {
    const r = evaluateFirebaseEnvGuard({
      hostname: 'app-legacy-staging.web.app',
      projectId: STAGING_PROJECT_ID,
    });
    expect(r.verdict).toBe('ok');
  });
  it('R13 §3: dev host + staging projectId = OK (uso autorizado dev)', () => {
    expect(
      evaluateFirebaseEnvGuard({ hostname: '127.0.0.1', projectId: STAGING_PROJECT_ID }).verdict
    ).toBe('ok');
    expect(
      evaluateFirebaseEnvGuard({ hostname: 'localhost', projectId: STAGING_PROJECT_ID }).verdict
    ).toBe('ok');
  });
});

describe('R12 §3 — evaluateFirebaseEnvGuard: casos de falla (el bug a prevenir)', () => {
  it('FAIL: staging host + prod projectId (bug R11 §6)', () => {
    const r = evaluateFirebaseEnvGuard({
      hostname: 'app-legacy-staging.web.app',
      projectId: PROD_PROJECT_ID,
    });
    expect(r.verdict).toBe('fail');
    expect(r.reason).toBe('staging-hostname-with-prod-projectId');
  });
  it('FAIL: staging host + projectId desconocido', () => {
    const r = evaluateFirebaseEnvGuard({
      hostname: 'app-legacy-staging.web.app',
      projectId: 'random-other-project',
    });
    expect(r.verdict).toBe('fail');
    expect(r.reason).toBe('staging-hostname-with-unknown-projectId');
  });
  it('FAIL: projectId ausente', () => {
    expect(evaluateFirebaseEnvGuard({ hostname: 'anywhere', projectId: '' }).verdict).toBe('fail');
    expect(evaluateFirebaseEnvGuard({ hostname: 'anywhere' }).verdict).toBe('fail');
    // @ts-expect-error
    expect(evaluateFirebaseEnvGuard({ hostname: 'anywhere', projectId: null }).verdict).toBe(
      'fail'
    );
  });
});

describe('R13 §3 — evaluateFirebaseEnvGuard: cruces desplegados = fail', () => {
  it('FAIL: prod host + staging projectId (R13 §3 — antes warn)', () => {
    const r = evaluateFirebaseEnvGuard({
      hostname: 'shimano-arg.github.io',
      projectId: STAGING_PROJECT_ID,
    });
    expect(r.verdict).toBe('fail');
    expect(r.reason).toBe('prod-hostname-with-staging-projectId');
  });
  it('FAIL: prod host + projectId desconocido (R13 §3 — antes warn)', () => {
    const r = evaluateFirebaseEnvGuard({
      hostname: 'shimano-arg.github.io',
      projectId: 'random-other-project',
    });
    expect(r.verdict).toBe('fail');
    expect(r.reason).toBe('prod-hostname-with-unknown-projectId');
  });
  it('FAIL: staging host + projectId desconocido', () => {
    const r = evaluateFirebaseEnvGuard({
      hostname: 'app-legacy-staging.web.app',
      projectId: 'random-other-project',
    });
    expect(r.verdict).toBe('fail');
    expect(r.reason).toBe('staging-hostname-with-unknown-projectId');
  });
});

describe('R13 §3 — dev/unknown hostnames generan warn', () => {
  it('WARN: dev (localhost) + prod projectId', () => {
    const r = evaluateFirebaseEnvGuard({
      hostname: 'localhost',
      projectId: PROD_PROJECT_ID,
    });
    expect(r.verdict).toBe('warn');
    expect(r.reason).toBe('dev-hostname-with-prod-projectId');
  });
  it('OK: dev (localhost) + staging projectId', () => {
    const r = evaluateFirebaseEnvGuard({
      hostname: 'localhost',
      projectId: STAGING_PROJECT_ID,
    });
    expect(r.verdict).toBe('ok');
  });
  it('WARN: hostname unknown (preview channel) + staging projectId', () => {
    const r = evaluateFirebaseEnvGuard({
      hostname: 'preview-xyz-shimano.web.app',
      projectId: STAGING_PROJECT_ID,
    });
    expect(r.verdict).toBe('warn');
    expect(r.reason).toBe('unknown-hostname-staging');
  });
});

describe('R12 §3 — enforceFirebaseEnvGuard: comportamiento', () => {
  it('lanza cuando el verdict es fail (staging + prod)', () => {
    expect(() =>
      enforceFirebaseEnvGuard({
        hostname: 'app-legacy-staging.web.app',
        projectId: PROD_PROJECT_ID,
      })
    ).toThrow(/staging-hostname-with-prod-projectId/);
  });
  it('R13 §3: lanza cuando prod host + staging projectId', () => {
    expect(() =>
      enforceFirebaseEnvGuard({
        hostname: 'shimano-arg.github.io',
        projectId: STAGING_PROJECT_ID,
      })
    ).toThrow(/prod-hostname-with-staging-projectId/);
  });
  it('invoca onWarn en warn (dev + prod) y NO lanza', () => {
    const onWarn = vi.fn();
    const r = enforceFirebaseEnvGuard(
      { hostname: 'localhost', projectId: PROD_PROJECT_ID },
      { onWarn }
    );
    expect(r.verdict).toBe('warn');
    expect(onWarn).toHaveBeenCalledOnce();
    expect(onWarn.mock.calls[0][0]).toContain('dev-hostname-with-prod-projectId');
  });
  it('no-op en ok', () => {
    const onWarn = vi.fn();
    const r = enforceFirebaseEnvGuard(
      { hostname: 'shimano-arg.github.io', projectId: PROD_PROJECT_ID },
      { onWarn }
    );
    expect(r.verdict).toBe('ok');
    expect(onWarn).not.toHaveBeenCalled();
  });
});
