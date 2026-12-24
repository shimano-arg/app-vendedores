/**
 * R24 P9 — BuyerRepository unit tests.
 *
 * El fallback a FIXTURE_BUYER_STATS se removio en R24 P9. Este archivo
 * verifica contratos minimos del repo:
 *   - sin `db` inyectado → tira Error('db required for buyer').
 *
 * Los tests de persistencia PG real viven en los behavioral y corren
 * con REQUIRE_PG=1. seed-dev-full.ts (R24 P9) puebla la tabla con
 * ~150 clientes y 4 ventanas (3/6/12/24m).
 */
import { describe, it, expect } from 'vitest';
import { createBuyerRepository } from '../src/repositories/buyer.repository';

describe('BuyerRepository (PG-only, R24 P9)', () => {
  it('listBuyers sin db tira db-required', async () => {
    const repo = createBuyerRepository({});
    await expect(repo.listBuyers({})).rejects.toThrow('db required for buyer');
  });

  it('getBuyerByCardCode sin db (cardCode valido) tira db-required', async () => {
    const repo = createBuyerRepository({});
    await expect(repo.getBuyerByCardCode('BUYER-001')).rejects.toThrow(
      'db required for buyer',
    );
  });

  it('getBuyerByCardCode cardCode invalido devuelve null (early return)', async () => {
    const repo = createBuyerRepository({});
    expect(await repo.getBuyerByCardCode('')).toBeNull();
    expect(await repo.getBuyerByCardCode('x'.repeat(65))).toBeNull();
  });

  it('deleteBuyer con cardCode vacio devuelve false sin tocar db', async () => {
    const repo = createBuyerRepository({});
    expect(await repo.deleteBuyer('')).toBe(false);
  });

  it('deleteBuyer con cardCode valido pero sin db tira db-required', async () => {
    const repo = createBuyerRepository({});
    await expect(repo.deleteBuyer('BUYER-001')).rejects.toThrow('db required for buyer');
  });
});
