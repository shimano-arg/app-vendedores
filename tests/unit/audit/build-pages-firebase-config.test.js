// @ts-check
/**
 * R12 §3 (2026-11-30) — tests de integracion del build pipeline con config
 * Firebase substituido en build-time. Valida:
 *  - BUILD_ENV=prod inyecta projectId `app-vendedores-shimano`.
 *  - BUILD_ENV=staging inyecta projectId `app-vendedores-staging`.
 *  - BUILD_ENV ausente/invalido hace fallar el build.
 *  - firebase-config-active.js publicado contiene el JSON serializado del config.
 *  - El index.html publicado tiene el <script src="./firebase-config-active.js">.
 *  - No hay trace de prod projectId operativo cuando BUILD_ENV=staging y viceversa
 *    (salvo el fallback del inline, que es esperado y no mezcla ambientes).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ACTIVE_CONFIG_FILENAME,
  BUILD_ENVS,
  buildSite,
  renderActiveConfigJs,
  resolveFirebaseConfigForEnv,
} from '../../../scripts/pages/build-pages-site.mjs';
import { PROD_CONFIG } from '../../../src/config/firebase.config.prod.js';
import { STAGING_CONFIG } from '../../../src/config/firebase.config.staging.js';

/** @type {string} */
let outRoot = '';

beforeEach(() => {
  outRoot = mkdtempSync(join(tmpdir(), 'pages-site-r12-'));
});
afterEach(() => {
  if (outRoot) rmSync(outRoot, { recursive: true, force: true });
});

describe('R12 §3 — resolveFirebaseConfigForEnv', () => {
  it('BUILD_ENV=prod resuelve PROD_CONFIG', () => {
    const r = resolveFirebaseConfigForEnv('prod');
    expect(r.env).toBe('prod');
    expect(r.config.projectId).toBe('app-vendedores-shimano');
    expect(r.config).toBe(PROD_CONFIG);
  });
  it('BUILD_ENV=staging resuelve STAGING_CONFIG', () => {
    const r = resolveFirebaseConfigForEnv('staging');
    expect(r.env).toBe('staging');
    expect(r.config.projectId).toBe('app-vendedores-staging');
    expect(r.config).toBe(STAGING_CONFIG);
  });
  it('BUILD_ENV ausente falla', () => {
    expect(() => resolveFirebaseConfigForEnv(undefined)).toThrow(/BUILD_ENV ausente/);
    expect(() => resolveFirebaseConfigForEnv('')).toThrow(/BUILD_ENV ausente/);
  });
  it('BUILD_ENV invalido falla', () => {
    expect(() => resolveFirebaseConfigForEnv('dev')).toThrow(/BUILD_ENV invalido/);
    expect(() => resolveFirebaseConfigForEnv('production')).toThrow(/BUILD_ENV invalido/);
    expect(() => resolveFirebaseConfigForEnv('PROD')).toThrow(/BUILD_ENV invalido/);
  });
  it('BUILD_ENVS incluye prod y staging solamente', () => {
    expect([...BUILD_ENVS].sort()).toEqual(['prod', 'staging']);
  });
});

describe('R12 §3 — renderActiveConfigJs: salida estable', () => {
  it('serializa prod como IIFE con window.__FIREBASE_CONFIG__', () => {
    const js = renderActiveConfigJs('prod', PROD_CONFIG);
    expect(js).toContain('window.__FIREBASE_CONFIG__');
    expect(js).toContain('"projectId": "app-vendedores-shimano"');
    expect(js).toContain('AUTO-GENERATED');
    expect(js).toContain('BUILD_ENV=prod');
    expect(js).not.toContain('app-vendedores-staging');
  });
  it('serializa staging con los valores correctos', () => {
    const js = renderActiveConfigJs('staging', STAGING_CONFIG);
    expect(js).toContain('"projectId": "app-vendedores-staging"');
    expect(js).toContain('BUILD_ENV=staging');
    expect(js).not.toContain('app-vendedores-shimano');
  });
  it('es idempotente (misma entrada => mismo output byte-identical)', () => {
    const a = renderActiveConfigJs('prod', PROD_CONFIG);
    const b = renderActiveConfigJs('prod', PROD_CONFIG);
    expect(a).toBe(b);
  });
});

describe('R12 §3 — buildSite: genera firebase-config-active.js', () => {
  it('BUILD_ENV=prod produce firebase-config-active.js con projectId prod', () => {
    const published = buildSite(join(outRoot, '_site'), { env: 'prod' });
    expect(published).toContain(ACTIVE_CONFIG_FILENAME);
    const content = readFileSync(join(outRoot, '_site', ACTIVE_CONFIG_FILENAME), 'utf8');
    expect(content).toContain('"projectId": "app-vendedores-shimano"');
    expect(content).toContain('window.__FIREBASE_CONFIG__');
    // staging projectId NO debe aparecer en el config activo.
    expect(content).not.toContain('app-vendedores-staging');
  });

  it('BUILD_ENV=staging produce firebase-config-active.js con projectId staging', () => {
    const published = buildSite(join(outRoot, '_site'), { env: 'staging' });
    expect(published).toContain(ACTIVE_CONFIG_FILENAME);
    const content = readFileSync(join(outRoot, '_site', ACTIVE_CONFIG_FILENAME), 'utf8');
    expect(content).toContain('"projectId": "app-vendedores-staging"');
    expect(content).toContain('window.__FIREBASE_CONFIG__');
    // prod projectId NO debe aparecer en el config activo staging.
    expect(content).not.toContain('app-vendedores-shimano');
  });

  it('BUILD_ENV ausente hace fallar el build', () => {
    const prev = process.env.BUILD_ENV;
    delete process.env.BUILD_ENV;
    try {
      expect(() => buildSite(join(outRoot, '_site'))).toThrow(/BUILD_ENV ausente/);
    } finally {
      if (prev !== undefined) process.env.BUILD_ENV = prev;
    }
  });

  it('BUILD_ENV invalido hace fallar el build', () => {
    expect(() => buildSite(join(outRoot, '_site'), { env: 'bogus' })).toThrow(/BUILD_ENV invalido/);
  });
});

describe('R12 §3 — index.html publicado hace referencia al config activo', () => {
  it('index.html contiene <script src="./firebase-config-active.js">', () => {
    buildSite(join(outRoot, '_site'), { env: 'prod' });
    const html = readFileSync(join(outRoot, '_site', 'index.html'), 'utf8');
    expect(html).toContain('<script src="./firebase-config-active.js">');
  });

  it('el <script src="./firebase-config-active.js"> aparece ANTES de <script src="./app.bundle.js">', () => {
    buildSite(join(outRoot, '_site'), { env: 'prod' });
    const html = readFileSync(join(outRoot, '_site', 'index.html'), 'utf8');
    // Comparamos los tags <script src="..."> exactos, no cualquier mencion
    // del archivo. El bundle tiene un <link rel="preload" ./app.bundle.js>
    // mucho antes del script tag, que no afecta el orden de ejecucion.
    const idxActive = html.indexOf('<script src="./firebase-config-active.js"></script>');
    const idxBundle = html.indexOf('<script src="./app.bundle.js"></script>');
    expect(idxActive).toBeGreaterThan(0);
    expect(idxBundle).toBeGreaterThan(0);
    expect(idxActive).toBeLessThan(idxBundle);
  });

  it('index.html tiene el guard inline (staging host + prod projectId refuses to boot)', () => {
    buildSite(join(outRoot, '_site'), { env: 'staging' });
    const html = readFileSync(join(outRoot, '_site', 'index.html'), 'utf8');
    // El guard inline en index.html. Sin esto, el bug R11 §6 seguiria latente
    // si el build no inyecta el config activo.
    expect(html).toMatch(/isStagingHost.*firebaseConfig\.projectId.*app-vendedores-shimano/s);
    expect(html).toContain('refusing to boot (R12 §3)');
  });
});

describe('R12 §3 — bundle staging no hace referencia operativa a prod projectId', () => {
  it('el config activo staging NO contiene projectId prod', () => {
    buildSite(join(outRoot, '_site'), { env: 'staging' });
    const activeCfg = readFileSync(join(outRoot, '_site', ACTIVE_CONFIG_FILENAME), 'utf8');
    // En el config activo (ambiente staging) no debe estar el projectId prod.
    expect(activeCfg).not.toContain('app-vendedores-shimano');
  });

  it('el config activo prod NO contiene projectId staging', () => {
    buildSite(join(outRoot, '_site'), { env: 'prod' });
    const activeCfg = readFileSync(join(outRoot, '_site', ACTIVE_CONFIG_FILENAME), 'utf8');
    expect(activeCfg).not.toContain('app-vendedores-staging');
  });

  it('firebase-config-active.js existe en ambos builds', () => {
    buildSite(join(outRoot, '_site'), { env: 'prod' });
    expect(existsSync(join(outRoot, '_site', ACTIVE_CONFIG_FILENAME))).toBe(true);

    const other = mkdtempSync(join(tmpdir(), 'pages-site-r12-stg-'));
    try {
      buildSite(join(other, '_site'), { env: 'staging' });
      expect(existsSync(join(other, '_site', ACTIVE_CONFIG_FILENAME))).toBe(true);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});
