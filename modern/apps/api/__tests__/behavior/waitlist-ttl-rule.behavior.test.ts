import { describe, it, expect } from 'vitest';
import {
  WAITLIST_TTL_DAYS,
  WAITLIST_TTL_SCOPE_SOURCE,
  isWaitlistExpired,
  detectExpired,
  computeAgeDays,
} from '../../src/rules/waitlist-ttl';

/**
 * R19 Frente B §8.a — Waitlist TTL rule (match contrato legacy).
 */

const NOW = '2026-12-01T12:00:00.000Z';

function daysAgo(days: number, base = NOW): string {
  const ms = Date.parse(base) - days * 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString();
}

describe('waitlist-ttl rule (R19 §8.a)', () => {
  it('contrato: WAITLIST_TTL_DAYS=7 (legacy v1280)', () => {
    expect(WAITLIST_TTL_DAYS).toBe(7);
    expect(WAITLIST_TTL_SCOPE_SOURCE).toBe('stock-asignado-batch');
  });

  it('source distinto NO expira (fuera de scope)', () => {
    const w = {
      id: 'w1',
      vendedorId: 'v1',
      clienteId: 'c1',
      source: 'crear-manual',
      createdAt: daysAgo(30),
    };
    expect(isWaitlistExpired(w, NOW)).toBe(false);
  });

  it('source null NO expira', () => {
    const w = {
      id: 'w1',
      vendedorId: 'v1',
      clienteId: 'c1',
      source: null,
      createdAt: daysAgo(30),
    };
    expect(isWaitlistExpired(w, NOW)).toBe(false);
  });

  it('source=stock-asignado-batch + edad 6d NO expira (TTL 7d)', () => {
    const w = {
      id: 'w1',
      vendedorId: 'v1',
      clienteId: 'c1',
      source: 'stock-asignado-batch',
      createdAt: daysAgo(6),
    };
    expect(isWaitlistExpired(w, NOW)).toBe(false);
  });

  it('source=stock-asignado-batch + edad 7d SI expira (umbral exacto)', () => {
    const w = {
      id: 'w1',
      vendedorId: 'v1',
      clienteId: 'c1',
      source: 'stock-asignado-batch',
      createdAt: daysAgo(7),
    };
    expect(isWaitlistExpired(w, NOW)).toBe(true);
  });

  it('source=stock-asignado-batch + edad 10d SI expira', () => {
    const w = {
      id: 'w1',
      vendedorId: 'v1',
      clienteId: 'c1',
      source: 'stock-asignado-batch',
      createdAt: daysAgo(10),
    };
    expect(isWaitlistExpired(w, NOW)).toBe(true);
  });

  it('materialized waitlists NO expiran aunque sean viejas', () => {
    const w = {
      id: 'w1',
      vendedorId: 'v1',
      clienteId: 'c1',
      source: 'stock-asignado-batch',
      createdAt: daysAgo(30),
      materializedAt: daysAgo(1),
    };
    expect(isWaitlistExpired(w, NOW)).toBe(false);
  });

  it('expiresAt pre-calculado tiene prioridad sobre createdAt', () => {
    const w = {
      id: 'w1',
      vendedorId: 'v1',
      clienteId: 'c1',
      source: 'stock-asignado-batch',
      createdAt: daysAgo(3),
      expiresAt: daysAgo(1), // Ya expiro segun expiresAt.
    };
    expect(isWaitlistExpired(w, NOW)).toBe(true);
  });

  it('detectExpired filtra lista y devuelve metadata', () => {
    const waitlists = [
      // In scope, expirados.
      {
        id: 'w1',
        vendedorId: 'v1',
        clienteId: 'c1',
        source: 'stock-asignado-batch',
        createdAt: daysAgo(10),
      },
      // In scope, no expirado.
      {
        id: 'w2',
        vendedorId: 'v1',
        clienteId: 'c2',
        source: 'stock-asignado-batch',
        createdAt: daysAgo(3),
      },
      // Fuera de scope, aunque viejo.
      {
        id: 'w3',
        vendedorId: 'v1',
        clienteId: 'c3',
        source: 'crear-manual',
        createdAt: daysAgo(30),
      },
    ];
    const expired = detectExpired(waitlists, NOW);
    expect(expired.length).toBe(1);
    expect(expired[0]!.id).toBe('w1');
    expect(expired[0]!.ageDays).toBeGreaterThanOrEqual(10);
  });

  it('computeAgeDays devuelve 0 para ISO invalido', () => {
    const w = {
      id: 'w1',
      vendedorId: 'v1',
      clienteId: 'c1',
      source: 'stock-asignado-batch',
      createdAt: 'garbage',
    };
    expect(computeAgeDays(w, NOW)).toBe(0);
  });
});
