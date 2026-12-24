/**
 * R24 P9 — TargetsRepository unit tests.
 *
 * El fallback a FIXTURE_TARGETS / FIXTURE_TARGET_ALTAS se removio en
 * R24 P9. Este archivo verifica contratos minimos del repo en modo
 * sin-db:
 *   - sin `db` inyectado → tira Error('db required for targets').
 *
 * Los tests de persistencia PG real viven en
 * `targets-persist-sql.behavior.test.ts` (REQUIRE_PG=1).
 */
import { describe, it, expect } from 'vitest';
import { createTargetsRepository } from '../src/repositories/targets.repository';

describe('TargetsRepository (PG-only, R24 P9)', () => {
  it('listTargets sin db tira db-required', async () => {
    const repo = createTargetsRepository({});
    await expect(repo.listTargets({})).rejects.toThrow('db required for targets');
  });

  it('getByVendedorYearMonth sin db tira db-required', async () => {
    const repo = createTargetsRepository({});
    await expect(repo.getByVendedorYearMonth('vendedor-1', 2026, 10)).rejects.toThrow(
      'db required for targets',
    );
  });

  it('getByVendedorYearMonth con input invalido devuelve null', async () => {
    const repo = createTargetsRepository({});
    // El guard de input corre ANTES del requireDb -> null (preserva
    // comportamiento original para no romper rutas).
    expect(await repo.getByVendedorYearMonth('', 2026, 10)).toBeNull();
    expect(await repo.getByVendedorYearMonth('v', Number.NaN, 10)).toBeNull();
  });

  it('upsertTarget sin db tira db-required', async () => {
    const repo = createTargetsRepository({});
    await expect(
      repo.upsertTarget('vendedor-1', {
        year: 2026,
        month: 5,
        targetByFamily: { REEL: 100, CANAS: 50, LINEAS: 25 },
        targetVisitas: 10,
        updatedBy: 'u',
        updatedByEmail: null,
      }),
    ).rejects.toThrow('db required for targets');
  });

  it('upsertTarget rechaza month fuera de rango (Zod) antes del db', async () => {
    const repo = createTargetsRepository({});
    // Zod parse corre antes del requireDb. Debe tirar ZodError.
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

  it('getTargetAltas sin db tira db-required', async () => {
    const repo = createTargetsRepository({});
    await expect(repo.getTargetAltas('vendedor-1', 2026, 10)).rejects.toThrow(
      'db required for targets',
    );
  });

  it('upsertTargetAltas valida sin duplicados antes del db', async () => {
    const repo = createTargetsRepository({});
    // El schema valida duplicados ANTES del requireDb -> Zod error.
    await expect(
      repo.upsertTargetAltas('vendedor-1', {
        year: 2026,
        month: 5,
        altaIds: ['cliente-a', 'cliente-a'],
        updatedBy: null,
      }),
    ).rejects.toThrow();
  });

  it('upsertTargetAltas sin db tira db-required (payload valido)', async () => {
    const repo = createTargetsRepository({});
    await expect(
      repo.upsertTargetAltas('vendedor-1', {
        year: 2026,
        month: 5,
        altaIds: [],
        updatedBy: null,
      }),
    ).rejects.toThrow('db required for targets');
  });
});
