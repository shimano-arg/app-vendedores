/**
 * R21 §8 + R22 Frente D — Tests `assertTestDatabaseSafety`.
 *
 * R22 reemplaza los chequeos negativos R21 (NO run.app) por
 * identificación POSITIVA:
 *   - TEST_DB_AUTHORIZED=1 opt-in.
 *   - URL whitelist pattern.
 *   - NODE_ENV en {test, development}.
 *   - EXPECTED_TEST_DB_NAME pin opcional.
 *   - Guard cloud-prod (heredado R21).
 *
 * NO requiere PG. Solo valida la lógica de guard environment.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertTestDatabaseSafety } from './db-setup.js';

// Snapshot y restore de env para no contaminar otros tests.
type EnvSnapshot = Record<string, string | undefined>;
const KEYS = [
  'NODE_ENV',
  'TEST_DATABASE_URL',
  'DATABASE_URL',
  'POSTGRES_HOST',
  'GCLOUD_PROJECT',
  'GCP_PROJECT',
  'FIREBASE_PROJECT_ID',
  'TEST_DB_AUTHORIZED',
  'TEST_DATABASE_URL_PATTERN',
  'EXPECTED_TEST_DB_NAME',
] as const;

function snapshot(): EnvSnapshot {
  const s: EnvSnapshot = {};
  for (const k of KEYS) s[k] = process.env[k];
  return s;
}
function restore(s: EnvSnapshot) {
  for (const k of KEYS) {
    if (s[k] === undefined) delete process.env[k];
    else process.env[k] = s[k];
  }
}
function clearAll() {
  for (const k of KEYS) delete process.env[k];
}

/** Baseline válido R22: todas las capas OK. */
function setBaselineLegit() {
  process.env.TEST_DB_AUTHORIZED = '1';
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL =
    'postgres://postgres:postgres@127.0.0.1:5432/shimano_vendedores_test';
}

describe('assertTestDatabaseSafety (R21 §8 + R22 Frente D)', () => {
  let snap: EnvSnapshot;
  beforeEach(() => {
    snap = snapshot();
    clearAll();
  });
  afterEach(() => restore(snap));

  describe('capa 1: TEST_DB_AUTHORIZED opt-in', () => {
    it('refusa si TEST_DB_AUTHORIZED no está seteado', () => {
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_URL =
        'postgres://postgres:p@127.0.0.1:5432/shimano_vendedores_test';
      expect(() => assertTestDatabaseSafety()).toThrow(
        /TEST_DB_AUTHORIZED!=1/,
      );
    });

    it('refusa si TEST_DB_AUTHORIZED=0', () => {
      process.env.TEST_DB_AUTHORIZED = '0';
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_URL =
        'postgres://postgres:p@127.0.0.1:5432/shimano_vendedores_test';
      expect(() => assertTestDatabaseSafety()).toThrow(
        /TEST_DB_AUTHORIZED!=1/,
      );
    });

    it('acepta con TEST_DB_AUTHORIZED=1 + resto legit', () => {
      setBaselineLegit();
      expect(() => assertTestDatabaseSafety()).not.toThrow();
    });
  });

  describe('capa 2: NODE_ENV legítimo', () => {
    it('refusa NODE_ENV=production', () => {
      setBaselineLegit();
      process.env.NODE_ENV = 'production';
      expect(() => assertTestDatabaseSafety()).toThrow(/NODE_ENV='production'/);
    });

    it('refusa NODE_ENV=staging', () => {
      setBaselineLegit();
      process.env.NODE_ENV = 'staging';
      expect(() => assertTestDatabaseSafety()).toThrow(/NODE_ENV='staging'/);
    });

    it('acepta NODE_ENV=test', () => {
      setBaselineLegit();
      expect(() => assertTestDatabaseSafety()).not.toThrow();
    });

    it('acepta NODE_ENV=development', () => {
      setBaselineLegit();
      process.env.NODE_ENV = 'development';
      process.env.DATABASE_URL =
        'postgres://postgres:p@127.0.0.1:5432/shimano_vendedores_dev';
      expect(() => assertTestDatabaseSafety()).not.toThrow();
    });
  });

  describe('capa 3: URL pattern whitelist', () => {
    it('refusa si DATABASE_URL no seteado', () => {
      process.env.TEST_DB_AUTHORIZED = '1';
      process.env.NODE_ENV = 'test';
      expect(() => assertTestDatabaseSafety()).toThrow(
        /DATABASE_URL\/TEST_DATABASE_URL no seteado/,
      );
    });

    it('refusa URL con usuario no-whitelist', () => {
      process.env.TEST_DB_AUTHORIZED = '1';
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_URL =
        'postgres://attacker:p@127.0.0.1:5432/shimano_vendedores_test';
      expect(() => assertTestDatabaseSafety()).toThrow(
        /no matchea pattern whitelist/,
      );
    });

    it('refusa URL con host no-whitelist', () => {
      process.env.TEST_DB_AUTHORIZED = '1';
      process.env.NODE_ENV = 'test';
      // Host remoto no listado (una IP arbitraria pública).
      process.env.DATABASE_URL =
        'postgres://postgres:p@203.0.113.42:5432/shimano_vendedores_test';
      expect(() => assertTestDatabaseSafety()).toThrow(
        /no matchea pattern whitelist/,
      );
    });

    it('refusa DB name prod-looking', () => {
      process.env.TEST_DB_AUTHORIZED = '1';
      process.env.NODE_ENV = 'test';
      // DB name que no matchea prefijos whitelist (ej. "production" literal).
      process.env.DATABASE_URL =
        'postgres://postgres:p@127.0.0.1:5432/production';
      expect(() => assertTestDatabaseSafety()).toThrow(
        /no matchea pattern whitelist/,
      );
    });

    it('acepta puerto random de embedded postgres', () => {
      process.env.TEST_DB_AUTHORIZED = '1';
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_URL =
        'postgres://postgres:p@127.0.0.1:55123/shimano_f8_test';
      expect(() => assertTestDatabaseSafety()).not.toThrow();
    });

    it('acepta f8_<nombre> para datasets de test F8', () => {
      process.env.TEST_DB_AUTHORIZED = '1';
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_URL =
        'postgres://postgres:p@127.0.0.1:5432/f8_rollback_test';
      expect(() => assertTestDatabaseSafety()).not.toThrow();
    });

    it('permite override via TEST_DATABASE_URL_PATTERN', () => {
      process.env.TEST_DB_AUTHORIZED = '1';
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_URL =
        'postgres://qa_user:p@qa-host.internal:5432/qa_scratch';
      process.env.TEST_DATABASE_URL_PATTERN =
        '^postgres://qa_user:[^@]*@qa-host\\.internal(:5432)?/qa_scratch$';
      expect(() => assertTestDatabaseSafety()).not.toThrow();
    });

    it('rechaza TEST_DATABASE_URL_PATTERN inválido como regex', () => {
      process.env.TEST_DB_AUTHORIZED = '1';
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_URL =
        'postgres://postgres:p@127.0.0.1:5432/shimano_vendedores_test';
      process.env.TEST_DATABASE_URL_PATTERN = '[unterminated';
      expect(() => assertTestDatabaseSafety()).toThrow(
        /pattern.*invalido|invalid/i,
      );
    });
  });

  describe('capa 4: EXPECTED_TEST_DB_NAME pin exacto', () => {
    it('acepta cuando DB name matchea EXPECTED_TEST_DB_NAME', () => {
      setBaselineLegit();
      process.env.EXPECTED_TEST_DB_NAME = 'shimano_vendedores_test';
      expect(() => assertTestDatabaseSafety()).not.toThrow();
    });

    it('refusa cuando DB name difiere de EXPECTED_TEST_DB_NAME', () => {
      setBaselineLegit();
      process.env.EXPECTED_TEST_DB_NAME = 'shimano_f8_test';
      // DATABASE_URL apunta a shimano_vendedores_test, expected quiere shimano_f8_test.
      expect(() => assertTestDatabaseSafety()).toThrow(
        /no coincide con EXPECTED_TEST_DB_NAME/,
      );
    });
  });

  describe('capa 5: guard cloud-prod (herencia R21)', () => {
    it('refusa POSTGRES_HOST *.run.app', () => {
      process.env.TEST_DB_AUTHORIZED = '1';
      process.env.NODE_ENV = 'test';
      process.env.POSTGRES_HOST = 'myapp-prod.run.app';
      process.env.DATABASE_URL =
        'postgres://postgres:p@127.0.0.1:5432/shimano_vendedores_test';
      expect(() => assertTestDatabaseSafety()).toThrow(/cloud-prod/);
    });

    it('refusa project-id con sufijo -prod', () => {
      setBaselineLegit();
      process.env.GCLOUD_PROJECT = 'my-service-prod';
      expect(() => assertTestDatabaseSafety()).toThrow(/project-id/);
    });

    it('refusa project-id con sufijo -production', () => {
      setBaselineLegit();
      process.env.FIREBASE_PROJECT_ID = 'myapp-production';
      expect(() => assertTestDatabaseSafety()).toThrow(/project-id/);
    });

    it('refusa cloudsql socket', () => {
      process.env.TEST_DB_AUTHORIZED = '1';
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_URL =
        'postgres://postgres:p@/shimano_vendedores_test?host=/cloudsql/proj:r:i';
      // Falla por doble motivo: URL no matchea pattern (sin host literal) y cloud-prod detectado.
      expect(() => assertTestDatabaseSafety()).toThrow();
    });

    it('refusa amazonaws RDS', () => {
      process.env.TEST_DB_AUTHORIZED = '1';
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_URL =
        'postgres://postgres:p@db.abcdef.us-east-1.rds.amazonaws.com:5432/shimano_vendedores_test';
      expect(() => assertTestDatabaseSafety()).toThrow();
    });
  });

  describe('casos combinados: túneles y escenarios sospechosos', () => {
    it('refusa URL con contraseña que sugiere prod', () => {
      // Aunque la password sea prod-looking, el matcher no la mira. El bloque
      // viene por otra capa: NODE_ENV=production.
      process.env.TEST_DB_AUTHORIZED = '1';
      process.env.NODE_ENV = 'production';
      process.env.DATABASE_URL =
        'postgres://postgres:prod-super-secret@127.0.0.1:5432/shimano_vendedores_test';
      expect(() => assertTestDatabaseSafety()).toThrow(/NODE_ENV='production'/);
    });

    it('túnel SSH simulado con URL loopback + EXPECTED_TEST_DB_NAME bloquea', () => {
      // Un túnel SSH contra prod expondría la DB en 127.0.0.1 con su nombre
      // real (ej. shimano_vendedores). Para distinguirla, EXPECTED_TEST_DB_NAME
      // pin exacto fuerza el nombre esperado del container efímero.
      process.env.TEST_DB_AUTHORIZED = '1';
      process.env.NODE_ENV = 'test';
      process.env.DATABASE_URL =
        'postgres://postgres:p@127.0.0.1:5432/shimano_vendedores'; // prod via túnel
      process.env.EXPECTED_TEST_DB_NAME = 'shimano_vendedores_test';
      expect(() => assertTestDatabaseSafety()).toThrow(
        /no coincide con EXPECTED_TEST_DB_NAME/,
      );
    });

    it('todas las capas OK + baseline legit', () => {
      setBaselineLegit();
      process.env.EXPECTED_TEST_DB_NAME = 'shimano_vendedores_test';
      expect(() => assertTestDatabaseSafety()).not.toThrow();
    });
  });
});
