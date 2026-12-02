/**
 * R21 §8 — Tests de la protección preventiva `assertTestDatabaseSafety`.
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

describe('assertTestDatabaseSafety (R21 §8)', () => {
  let snap: EnvSnapshot;
  beforeEach(() => {
    snap = snapshot();
    clearAll();
  });
  afterEach(() => restore(snap));

  it('refusa si NODE_ENV no es test y no hay TEST_DATABASE_URL', () => {
    process.env.NODE_ENV = 'development';
    process.env.POSTGRES_HOST = 'localhost';
    expect(() => assertTestDatabaseSafety()).toThrow(
      /NODE_ENV='development'/,
    );
  });

  it('acepta NODE_ENV=test + host localhost', () => {
    process.env.NODE_ENV = 'test';
    process.env.POSTGRES_HOST = 'localhost';
    expect(() => assertTestDatabaseSafety()).not.toThrow();
  });

  it('acepta TEST_DATABASE_URL con 127.0.0.1', () => {
    process.env.TEST_DATABASE_URL =
      'postgres://user:pw@127.0.0.1:5432/shimano_test';
    expect(() => assertTestDatabaseSafety()).not.toThrow();
  });

  it('acepta embedded postgres', () => {
    process.env.NODE_ENV = 'test';
    process.env.POSTGRES_HOST = 'embedded';
    expect(() => assertTestDatabaseSafety()).not.toThrow();
  });

  it('refusa host productivo *.run.app', () => {
    process.env.NODE_ENV = 'test';
    process.env.POSTGRES_HOST = 'myapp-prod.run.app';
    expect(() => assertTestDatabaseSafety()).toThrow(
      /cloud-prod|desechable/,
    );
  });

  it('refusa cloudsql target', () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL =
      'postgres://u:p@/proj:region:instance?host=/cloudsql/proj:r:i';
    expect(() => assertTestDatabaseSafety()).toThrow(/cloud-prod/);
  });

  it('refusa project-id -prod', () => {
    process.env.NODE_ENV = 'test';
    process.env.POSTGRES_HOST = 'localhost';
    process.env.GCLOUD_PROJECT = 'my-service-prod';
    expect(() => assertTestDatabaseSafety()).toThrow(/project-id/);
  });

  it('refusa project-id -production', () => {
    process.env.NODE_ENV = 'test';
    process.env.POSTGRES_HOST = 'localhost';
    process.env.FIREBASE_PROJECT_ID = 'myapp-production';
    expect(() => assertTestDatabaseSafety()).toThrow(/project-id/);
  });

  it('refusa amazonaws RDS', () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL =
      'postgres://u:p@db.abcdef.us-east-1.rds.amazonaws.com:5432/app';
    expect(() => assertTestDatabaseSafety()).toThrow(/cloud-prod/);
  });

  it('acepta DATABASE_URL con -test al final del hostname', () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = 'postgres://u:p@db-test:5432/app';
    expect(() => assertTestDatabaseSafety()).not.toThrow();
  });
});
