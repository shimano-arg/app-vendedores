/**
 * R24 P11.G — Tests de comportamiento: confirm concurrente + commit_version.
 *
 * Problema (detectado en P10.G #34):
 *   En fixture-mode, dos confirm() en paralelo sobre el MISMO pedido
 *   duplican reservas de stock (se incrementa `reservado` dos veces).
 *   Causa raíz: falta el equivalente del `_commitVersion + runTransaction`
 *   legacy que serializa confirms concurrentes.
 *
 * Fix:
 *   - Columna pedidos.commit_version (migration 041).
 *   - Repo acepta opts.expectedVersion; UPDATE condicionado por version.
 *   - Si otro worker avanzo la version -> CommitVersionConflictError.
 *   - Ruta Hono traduce a HTTP 409 + code='commit_version_conflict'.
 *
 * Scope de estos tests:
 *   1. Dos confirm paralelos del mismo pedido -> 1 success + 1 conflict.
 *      Reservado se incrementa UNA sola vez (no 2x).
 *   2. Confirm con expectedVersion stale sobre pedido ya confirmed -> conflict.
 *   3. Confirm secuencial sin expected (backcompat) -> idempotente.
 *   4. Confirm con expectedVersion correcta (0) -> success, version pasa a 1.
 *   5. State invariante: pedido queda confirmed, lineas tambien.
 */

import { describe, it, expect } from 'vitest';
import { createStockRepository } from '../../src/repositories/stock.repository.js';
import { createBackorderRepository } from '../../src/repositories/backorder.repository.js';
import {
  createPedidosTxRepository,
  CommitVersionConflictError,
} from '../../src/repositories/pedidos-tx.repository.js';

function freshRepos() {
  const stockRepo = createStockRepository();
  stockRepo._fixtureReset();
  const backorderRepo = createBackorderRepository();
  backorderRepo._fixtureReset();
  const repo = createPedidosTxRepository({ stockRepo, backorderRepo });
  repo._fixtureReset();
  return { stockRepo, backorderRepo, repo };
}

describe('R24 P11.G — confirm con commit_version (optimistic lock)', () => {
  it('pedido recien creado arranca con commitVersion=0', async () => {
    const { repo } = freshRepos();
    const p = await repo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    expect(p.commitVersion).toBe(0);
  });

  it('confirm con expectedVersion correcto incrementa a 1', async () => {
    const { repo } = freshRepos();
    const p = await repo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    const confirmed = await repo.confirm(p.id, {
      byVendorKey: 'v1',
      isAdmin: false,
      expectedVersion: 0,
    });
    expect(confirmed.state).toBe('confirmed');
    expect(confirmed.commitVersion).toBe(1);
  });

  it('confirm sin expected sobre pedido ya confirmed es idempotente', async () => {
    const { repo, stockRepo } = freshRepos();
    const p = await repo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 100 }],
    });
    const libreInicial = await stockRepo.getDisponible('SKU-DEMO-001');
    await repo.confirm(p.id, { byVendorKey: 'v1', isAdmin: false });
    const libreTrasPrimerConfirm = await stockRepo.getDisponible('SKU-DEMO-001');
    expect(libreTrasPrimerConfirm).toBe(libreInicial - 10);
    // Segundo confirm sin expected: debe ser idempotente, no duplicar reserva.
    const again = await repo.confirm(p.id, { byVendorKey: 'v1', isAdmin: false });
    expect(again.state).toBe('confirmed');
    expect(again.commitVersion).toBe(1);
    expect(await stockRepo.getDisponible('SKU-DEMO-001')).toBe(libreTrasPrimerConfirm);
  });

  it('confirm con expectedVersion stale (0) sobre pedido ya confirmed → conflict', async () => {
    const { repo } = freshRepos();
    const p = await repo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    await repo.confirm(p.id, {
      byVendorKey: 'v1',
      isAdmin: false,
      expectedVersion: 0,
    });
    await expect(
      repo.confirm(p.id, {
        byVendorKey: 'v1',
        isAdmin: false,
        expectedVersion: 0,
      }),
    ).rejects.toBeInstanceOf(CommitVersionConflictError);
  });

  it('confirm con expectedVersion=1 sobre pedido ya confirmed en v1 → idempotente (no conflict)', async () => {
    const { repo } = freshRepos();
    const p = await repo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    const c1 = await repo.confirm(p.id, {
      byVendorKey: 'v1',
      isAdmin: false,
      expectedVersion: 0,
    });
    expect(c1.commitVersion).toBe(1);
    // Caller envia la version que ya coincide con el estado confirmed.
    const c2 = await repo.confirm(p.id, {
      byVendorKey: 'v1',
      isAdmin: false,
      expectedVersion: 1,
    });
    expect(c2.state).toBe('confirmed');
    expect(c2.commitVersion).toBe(1);
  });

  // ================================================================
  // El test central del fix: dos confirm concurrentes.
  // ================================================================

  it('Promise.all([confirm(v0), confirm(v0)]) → 1 cumple + 1 conflict; reservado +1 solo', async () => {
    const { repo, stockRepo } = freshRepos();
    const p = await repo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 100 }],
    });
    const libreInicial = await stockRepo.getDisponible('SKU-DEMO-001');
    const niveles0 = await stockRepo.getLevels('SKU-DEMO-001');
    const reservadoInicial = niveles0?.reservado ?? 0;

    const results = await Promise.allSettled([
      repo.confirm(p.id, { byVendorKey: 'v1', isAdmin: false, expectedVersion: 0 }),
      repo.confirm(p.id, { byVendorKey: 'v1', isAdmin: false, expectedVersion: 0 }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);

    // El fallido debe ser CommitVersionConflictError.
    const err = (rejected[0] as PromiseRejectedResult).reason;
    expect(err).toBeInstanceOf(CommitVersionConflictError);
    expect((err as CommitVersionConflictError).code).toBe('commit_version_conflict');

    // El exitoso debe tener commitVersion=1 y state=confirmed.
    const ok = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof repo.confirm>>>).value;
    expect(ok.state).toBe('confirmed');
    expect(ok.commitVersion).toBe(1);

    // Reservado se incremento UNA sola vez (no duplicado).
    const nivelesFinal = await stockRepo.getLevels('SKU-DEMO-001');
    expect(nivelesFinal?.reservado).toBe(reservadoInicial + 10);
    expect(await stockRepo.getDisponible('SKU-DEMO-001')).toBe(libreInicial - 10);
  });

  it('5 confirm concurrentes del mismo pedido → 1 success + 4 conflicts; reservado unico', async () => {
    const { repo, stockRepo } = freshRepos();
    const p = await repo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 7, precioUnitario: 100 }],
    });
    const libreInicial = await stockRepo.getDisponible('SKU-DEMO-001');

    const attempts = Array.from({ length: 5 }, () =>
      repo.confirm(p.id, { byVendorKey: 'v1', isAdmin: false, expectedVersion: 0 }),
    );
    const results = await Promise.allSettled(attempts);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(4);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(CommitVersionConflictError);
    }
    expect(await stockRepo.getDisponible('SKU-DEMO-001')).toBe(libreInicial - 7);
  });

  it('confirm con expectedVersion que no matchea (pedido pending, caller envia v=5) → conflict sin mutar', async () => {
    const { repo, stockRepo } = freshRepos();
    const p = await repo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 3, precioUnitario: 100 }],
    });
    const libreAntes = await stockRepo.getDisponible('SKU-DEMO-001');

    await expect(
      repo.confirm(p.id, {
        byVendorKey: 'v1',
        isAdmin: false,
        expectedVersion: 5,
      }),
    ).rejects.toBeInstanceOf(CommitVersionConflictError);

    // Nada muto: pedido sigue pending, stock libre intacto.
    const fresh = await repo.getById(p.id);
    expect(fresh?.state).toBe('pending');
    expect(fresh?.commitVersion).toBe(0);
    expect(await stockRepo.getDisponible('SKU-DEMO-001')).toBe(libreAntes);
  });
});
