import { describe, expect, it } from 'vitest';
import { parseArgs } from '../src/config.js';

describe('config.ts', () => {
  it('defaults: source=fixtures, mode=dry-run', () => {
    const cfg = parseArgs([]);
    expect(cfg.source).toBe('fixtures');
    expect(cfg.mode).toBe('dry-run');
  });

  it('acepta --commit', () => {
    const cfg = parseArgs(['--commit']);
    expect(cfg.mode).toBe('commit');
  });

  it('firestore requiere --project', () => {
    expect(() => parseArgs(['--source=firestore'])).toThrow(/project/);
  });

  it('prod commit requiere --yes-i-am-sure + --authorized-by', () => {
    expect(() =>
      parseArgs(['--source=firestore', '--project=prod-foo', '--commit']),
    ).toThrow(/yes-i-am-sure/);
  });

  it('staging commit no requiere flag', () => {
    const cfg = parseArgs(['--source=firestore', '--project=app-vendedores-staging', '--commit']);
    expect(cfg.mode).toBe('commit');
    expect(cfg.project).toBe('app-vendedores-staging');
  });

  it('prod commit OK con flags', () => {
    const cfg = parseArgs([
      '--source=firestore',
      '--project=app-vendedores-prod',
      '--commit',
      '--yes-i-am-sure',
      '--authorized-by=TICKET-123',
    ]);
    expect(cfg.yesIAmSure).toBe(true);
    expect(cfg.authorizedBy).toBe('TICKET-123');
  });

  it('--only parsea lista csv', () => {
    const cfg = parseArgs(['--only=productos,clientes']);
    expect(cfg.only).toEqual(['productos', 'clientes']);
  });
});
