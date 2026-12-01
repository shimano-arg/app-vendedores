import { describe, it, expect, beforeEach } from 'vitest';
import { createPlannerPositionsRepository } from '../../src/repositories/planner-positions.repository';

/**
 * R19 Frente B §8.f — Planner drag-drop persistence.
 */

describe('planner-positions repository (R19 §8.f, fixture)', () => {
  let repo: ReturnType<typeof createPlannerPositionsRepository>;

  beforeEach(() => {
    repo = createPlannerPositionsRepository({});
    repo._fixtureReset();
  });

  it('upsert crea nueva posicion si no existe', async () => {
    const r = await repo.upsert({
      userUid: 'u1',
      pedidoId: 'p1',
      columnOverride: 'confirmado',
      positionIndex: 1.5,
      updatedByUid: 'u1',
    });
    expect(r.userUid).toBe('u1');
    expect(r.pedidoId).toBe('p1');
    expect(r.columnOverride).toBe('confirmado');
    expect(r.positionIndex).toBe(1.5);
    expect(r.id).toMatch(/^pp-/);
  });

  it('upsert mismo (user, pedido) actualiza en vez de duplicar', async () => {
    const r1 = await repo.upsert({
      userUid: 'u1',
      pedidoId: 'p1',
      columnOverride: 'pending',
      positionIndex: 1,
      updatedByUid: 'u1',
    });
    const r2 = await repo.upsert({
      userUid: 'u1',
      pedidoId: 'p1',
      columnOverride: 'confirmado',
      positionIndex: 2.5,
      updatedByUid: 'u1',
    });
    expect(r1.id).toBe(r2.id);
    expect(r2.columnOverride).toBe('confirmado');
    expect(r2.positionIndex).toBe(2.5);
    expect(repo._fixtureSize()).toBe(1);
  });

  it('positions por usuario son INDEPENDIENTES (scope)', async () => {
    await repo.upsert({
      userUid: 'pablo',
      pedidoId: 'p1',
      columnOverride: 'confirmado',
      positionIndex: 1,
      updatedByUid: 'pablo',
    });
    await repo.upsert({
      userUid: 'maria',
      pedidoId: 'p1',
      columnOverride: 'pending',
      positionIndex: 2,
      updatedByUid: 'maria',
    });
    const pPablo = await repo.getForUserPedido('pablo', 'p1');
    const pMaria = await repo.getForUserPedido('maria', 'p1');
    expect(pPablo?.columnOverride).toBe('confirmado');
    expect(pMaria?.columnOverride).toBe('pending');
    expect(repo._fixtureSize()).toBe(2);
  });

  it('listByUser ordena por positionIndex ASC', async () => {
    await repo.upsert({
      userUid: 'u1',
      pedidoId: 'p-late',
      columnOverride: 'pending',
      positionIndex: 10,
      updatedByUid: 'u1',
    });
    await repo.upsert({
      userUid: 'u1',
      pedidoId: 'p-mid',
      columnOverride: 'pending',
      positionIndex: 5,
      updatedByUid: 'u1',
    });
    await repo.upsert({
      userUid: 'u1',
      pedidoId: 'p-early',
      columnOverride: 'pending',
      positionIndex: 1,
      updatedByUid: 'u1',
    });
    const list = await repo.listByUser('u1');
    expect(list.map((p) => p.pedidoId)).toEqual(['p-early', 'p-mid', 'p-late']);
  });

  it('remove quita solo esa combinacion usuario+pedido', async () => {
    await repo.upsert({
      userUid: 'u1',
      pedidoId: 'p1',
      columnOverride: 'confirmado',
      positionIndex: 1,
      updatedByUid: 'u1',
    });
    await repo.upsert({
      userUid: 'u1',
      pedidoId: 'p2',
      columnOverride: 'facturar',
      positionIndex: 2,
      updatedByUid: 'u1',
    });
    const removed = await repo.remove('u1', 'p1');
    expect(removed).toBe(true);
    const list = await repo.listByUser('u1');
    expect(list.length).toBe(1);
    expect(list[0]!.pedidoId).toBe('p2');
  });

  it('remove inexistente devuelve false', async () => {
    const removed = await repo.remove('u1', 'p-ghost');
    expect(removed).toBe(false);
  });

  it('columnOverride null se preserva (usar derivada)', async () => {
    const r = await repo.upsert({
      userUid: 'u1',
      pedidoId: 'p1',
      columnOverride: null,
      positionIndex: 3.25,
      updatedByUid: 'u1',
    });
    expect(r.columnOverride).toBeNull();
    expect(r.positionIndex).toBe(3.25);
  });

  it('positionIndex float-based permite inserts intermedios sin rebalance', async () => {
    await repo.upsert({
      userUid: 'u1',
      pedidoId: 'p1',
      columnOverride: 'pending',
      positionIndex: 1,
      updatedByUid: 'u1',
    });
    await repo.upsert({
      userUid: 'u1',
      pedidoId: 'p3',
      columnOverride: 'pending',
      positionIndex: 2,
      updatedByUid: 'u1',
    });
    // Inserto p2 en el medio con float.
    await repo.upsert({
      userUid: 'u1',
      pedidoId: 'p2',
      columnOverride: 'pending',
      positionIndex: 1.5,
      updatedByUid: 'u1',
    });
    const list = await repo.listByUser('u1');
    expect(list.map((p) => p.pedidoId)).toEqual(['p1', 'p2', 'p3']);
  });

  it('rechaza updatedByUid vacio', async () => {
    await expect(
      repo.upsert({
        userUid: 'u1',
        pedidoId: 'p1',
        columnOverride: 'pending',
        positionIndex: 1,
        updatedByUid: '',
      }),
    ).rejects.toThrow('invalid_upsert_input');
  });
});
