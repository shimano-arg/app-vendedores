import { describe, it, expect } from 'vitest';
import {
  TargetSchema,
  TargetByFamilySchema,
  TargetUpsertSchema,
  TargetQuerySchema,
  TargetAltasSchema,
  isTargetEmpty,
  targetLegacyDocId,
  FIXTURE_TARGETS,
  FIXTURE_TARGET_ALTAS,
} from '../src/index.js';

/**
 * R15 §9 Bloque C (3) — Zod Targets.
 */

describe('TargetByFamilySchema', () => {
  it('acepta todos null', () => {
    expect(() => TargetByFamilySchema.parse({ REEL: null, CANAS: null, LINEAS: null })).not.toThrow();
  });
  it('acepta mezcla', () => {
    expect(() =>
      TargetByFamilySchema.parse({ REEL: 1000, CANAS: null, LINEAS: 2000 }),
    ).not.toThrow();
  });
  it('rechaza negativo', () => {
    expect(TargetByFamilySchema.safeParse({ REEL: -1, CANAS: 0, LINEAS: 0 }).success).toBe(false);
  });
});

describe('TargetSchema', () => {
  it('parse fixtures OK', () => {
    for (const t of FIXTURE_TARGETS) {
      expect(() => TargetSchema.parse(t)).not.toThrow();
    }
  });

  it('rechaza year < 2020', () => {
    expect(TargetSchema.safeParse({ ...FIXTURE_TARGETS[0], year: 2019 }).success).toBe(false);
  });

  it('rechaza month fuera de [0, 11]', () => {
    expect(TargetSchema.safeParse({ ...FIXTURE_TARGETS[0], month: 12 }).success).toBe(false);
    expect(TargetSchema.safeParse({ ...FIXTURE_TARGETS[0], month: -1 }).success).toBe(false);
  });

  it('rechaza targetArs que no suma familias asignadas', () => {
    const bad = {
      ...FIXTURE_TARGETS[0],
      targetArs: 999999, // familias suman 3M
    };
    expect(TargetSchema.safeParse(bad).success).toBe(false);
  });

  it('acepta targetArs fuera de suma cuando NO hay familias asignadas', () => {
    const t = {
      ...FIXTURE_TARGETS[0],
      targetArs: 500000,
      targetByFamily: { REEL: null, CANAS: null, LINEAS: null },
    };
    expect(() => TargetSchema.parse(t)).not.toThrow();
  });

  it('rechaza email invalido en updatedByEmail', () => {
    expect(
      TargetSchema.safeParse({ ...FIXTURE_TARGETS[0], updatedByEmail: 'not-an-email' }).success,
    ).toBe(false);
  });
});

describe('TargetUpsertSchema', () => {
  it('deriva targetArs de la suma', () => {
    const upsert = TargetUpsertSchema.parse({
      year: 2026,
      month: 11,
      targetByFamily: { REEL: 100, CANAS: 200, LINEAS: 50 },
      targetVisitas: 10,
      updatedBy: 'u',
      updatedByEmail: null,
    });
    expect(upsert.targetArs).toBe(350);
  });

  it('familias null tratadas como 0', () => {
    const upsert = TargetUpsertSchema.parse({
      year: 2026,
      month: 11,
      targetByFamily: { REEL: null, CANAS: 100, LINEAS: null },
      targetVisitas: null,
      updatedBy: null,
      updatedByEmail: null,
    });
    expect(upsert.targetArs).toBe(100);
  });

  it('conserva visitas cuando el objetivo monetario es cero', () => {
    const upsert = TargetUpsertSchema.parse({
      year: 2026,
      month: 11,
      targetByFamily: { REEL: null, CANAS: null, LINEAS: null },
      targetVisitas: 20,
      updatedBy: 'u',
      updatedByEmail: null,
    });

    expect(upsert.targetArs).toBe(0);
    expect(upsert.targetVisitas).toBe(20);
    expect(isTargetEmpty(upsert)).toBe(false);
  });
});

describe('isTargetEmpty', () => {
  it('true cuando todo null', () => {
    const upsert = TargetUpsertSchema.parse({
      year: 2026,
      month: 0,
      targetByFamily: { REEL: null, CANAS: null, LINEAS: null },
      targetVisitas: null,
      updatedBy: null,
      updatedByEmail: null,
    });
    expect(isTargetEmpty(upsert)).toBe(true);
  });

  it('false cuando una familia asignada', () => {
    const upsert = TargetUpsertSchema.parse({
      year: 2026,
      month: 0,
      targetByFamily: { REEL: 1, CANAS: null, LINEAS: null },
      targetVisitas: null,
      updatedBy: null,
      updatedByEmail: null,
    });
    expect(isTargetEmpty(upsert)).toBe(false);
  });

  it('false cuando visitas asignadas', () => {
    const upsert = TargetUpsertSchema.parse({
      year: 2026,
      month: 0,
      targetByFamily: { REEL: null, CANAS: null, LINEAS: null },
      targetVisitas: 0,
      updatedBy: null,
      updatedByEmail: null,
    });
    expect(isTargetEmpty(upsert)).toBe(false);
  });
});

describe('targetLegacyDocId', () => {
  it('replica formato legacy: NORM_YYYY_MM', () => {
    expect(targetLegacyDocId('Santiago Esteban', 2026, 10)).toBe('SANTIAGO_ESTEBAN_2026_10');
    expect(targetLegacyDocId('vendedor-1', 2026, 0)).toBe('VENDEDOR_1_2026_00');
    expect(targetLegacyDocId('Ioannis Plakoudakis', 2025, 11)).toBe('IOANNIS_PLAKOUDAKIS_2025_11');
  });

  it('colapsa guiones-bajos repetidos', () => {
    expect(targetLegacyDocId('__foo--bar__', 2026, 5)).toBe('FOO_BAR_2026_05');
  });
});

describe('TargetQuerySchema', () => {
  it('coerce year/month/limit', () => {
    const q = TargetQuerySchema.parse({ year: '2026', month: '5', limit: '10' });
    expect(q.year).toBe(2026);
    expect(q.month).toBe(5);
    expect(q.limit).toBe(10);
  });

  it('defaults', () => {
    const q = TargetQuerySchema.parse({});
    expect(q.limit).toBe(50);
    expect(q.offset).toBe(0);
  });
});

describe('TargetAltasSchema', () => {
  it('parse fixtures OK', () => {
    for (const a of FIXTURE_TARGET_ALTAS) {
      expect(() => TargetAltasSchema.parse(a)).not.toThrow();
    }
  });
  it('rechaza altaIds duplicados', () => {
    expect(
      TargetAltasSchema.safeParse({ ...FIXTURE_TARGET_ALTAS[0], altaIds: ['x', 'x'] }).success,
    ).toBe(false);
  });
  it('acepta altaIds vacio', () => {
    expect(() =>
      TargetAltasSchema.parse({ ...FIXTURE_TARGET_ALTAS[0], altaIds: [] }),
    ).not.toThrow();
  });
});
