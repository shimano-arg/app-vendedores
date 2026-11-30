import { describe, it, expect } from 'vitest';
import { createTargetsRepository } from '../src/repositories/targets.repository';
import { FIXTURE_TARGETS } from '@shimano/shared';

describe('TargetsRepository (fixtures)', () => {
  it('listTargets sin filtros devuelve todos', async () => {
    const repo = createTargetsRepository({});
    const r = await repo.listTargets({});
    expect(r.total).toBe(FIXTURE_TARGETS.length);
  });

  it('listTargets filtra por vendedorId', async () => {
    const repo = createTargetsRepository({});
    const r = await repo.listTargets({ vendedorId: 'vendedor-1' });
    for (const t of r.data) {
      expect(t.vendedorId).toBe('vendedor-1');
    }
  });

  it('listTargets filtra por year+month', async () => {
    const repo = createTargetsRepository({});
    const r = await repo.listTargets({ year: '2026', month: '11' });
    for (const t of r.data) {
      expect(t.year).toBe(2026);
      expect(t.month).toBe(11);
    }
  });

  it('listTargets orden year+month desc', async () => {
    const repo = createTargetsRepository({});
    const r = await repo.listTargets({});
    for (let i = 1; i < r.data.length; i++) {
      const prev = r.data[i - 1]!;
      const curr = r.data[i]!;
      expect(prev.year * 12 + prev.month >= curr.year * 12 + curr.month).toBe(true);
    }
  });

  it('getByVendedorYearMonth existente', async () => {
    const repo = createTargetsRepository({});
    const t = await repo.getByVendedorYearMonth('vendedor-1', 2026, 10);
    expect(t?.targetArs).toBe(3000000);
  });

  it('getByVendedorYearMonth inexistente', async () => {
    const repo = createTargetsRepository({});
    expect(await repo.getByVendedorYearMonth('ghost', 2026, 0)).toBeNull();
  });

  it('upsertTarget calcula targetArs de la suma', async () => {
    const repo = createTargetsRepository({});
    const t = await repo.upsertTarget('vendedor-3', {
      year: 2026,
      month: 5,
      targetByFamily: { REEL: 100, CANAS: 50, LINEAS: 25 },
      targetVisitas: 10,
      updatedBy: 'u',
      updatedByEmail: null,
    });
    expect(t?.targetArs).toBe(175);
    expect(t?.legacyDocId).toBe('VENDEDOR_3_2026_05');
  });

  it('upsertTarget vacio → delete (regla v1335)', async () => {
    const repo = createTargetsRepository({});
    const t = await repo.upsertTarget('vendedor-3', {
      year: 2026,
      month: 0,
      targetByFamily: { REEL: null, CANAS: null, LINEAS: null },
      targetVisitas: null,
      updatedBy: null,
      updatedByEmail: null,
    });
    expect(t).toBeNull();
  });

  it('upsertTarget rechaza month fuera de rango (Zod)', async () => {
    const repo = createTargetsRepository({});
    await expect(
      repo.upsertTarget('vendedor-1', {
        year: 2026,
        month: 12,
        targetByFamily: { REEL: null, CANAS: null, LINEAS: null },
        targetVisitas: null,
        updatedBy: null,
        updatedByEmail: null,
      }),
    ).rejects.toThrow();
  });

  it('getCumulative suma enero-noviembre 2026 para vendedor-1', async () => {
    const repo = createTargetsRepository({});
    const cum = await repo.getCumulative('vendedor-1', 2026, 11);
    // fixtures tienen month 10 y 11 asignados (fiumi: 3M + 2.5M).
    expect(cum.sum).toBe(3000000 + 2500000);
    expect(cum.monthsAssigned).toBe(2);
    expect(cum.monthsMissing).toBe(10);
  });

  it('getTargetAltas existente y inexistente', async () => {
    const repo = createTargetsRepository({});
    const t = await repo.getTargetAltas('vendedor-1', 2026, 10);
    expect(t?.altaIds.length).toBe(2);
    expect(await repo.getTargetAltas('ghost', 2026, 0)).toBeNull();
  });

  it('upsertTargetAltas valida sin duplicados', async () => {
    const repo = createTargetsRepository({});
    await expect(
      repo.upsertTargetAltas('vendedor-1', {
        year: 2026,
        month: 5,
        altaIds: ['cliente-a', 'cliente-a'],
        updatedBy: null,
      }),
    ).rejects.toThrow();
  });

  it('upsertTargetAltas acepta array vacio', async () => {
    const repo = createTargetsRepository({});
    const t = await repo.upsertTargetAltas('vendedor-1', {
      year: 2026,
      month: 5,
      altaIds: [],
      updatedBy: null,
    });
    expect(t.altaIds.length).toBe(0);
  });
});
