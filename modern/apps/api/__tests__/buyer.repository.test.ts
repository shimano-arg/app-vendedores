import { describe, it, expect } from 'vitest';
import { createBuyerRepository } from '../src/repositories/buyer.repository';
import { FIXTURE_BUYER_STATS } from '@shimano/shared';

/**
 * R15 §9 Bloque C (1) — Tests unitarios BuyerRepository en modo fixtures.
 */

describe('BuyerRepository (fixtures)', () => {
  it('listBuyers sin filtros devuelve 3 fixtures', async () => {
    const repo = createBuyerRepository({});
    const r = await repo.listBuyers({});
    expect(r.total).toBe(FIXTURE_BUYER_STATS.length);
  });

  it('listBuyers ordena por montoTotal24m desc', async () => {
    const repo = createBuyerRepository({});
    const r = await repo.listBuyers({});
    for (let i = 1; i < r.data.length; i++) {
      expect(r.data[i - 1]!.montoTotal24m >= r.data[i]!.montoTotal24m).toBe(true);
    }
  });

  it('listBuyers filtra por provincia', async () => {
    const repo = createBuyerRepository({});
    const r = await repo.listBuyers({ provincia: 'Buenos Aires' });
    for (const b of r.data) {
      expect(b.provincia).toBe('Buenos Aires');
    }
  });

  it('listBuyers busqueda por q matchea cardCode', async () => {
    const repo = createBuyerRepository({});
    const r = await repo.listBuyers({ q: 'BUYER-FX-001' });
    expect(r.data.some((b) => b.cardCode === 'BUYER-FX-001')).toBe(true);
  });

  it('listBuyers minMonto24m filtra inactivos', async () => {
    const repo = createBuyerRepository({});
    const r = await repo.listBuyers({ minMonto24m: '1' });
    for (const b of r.data) {
      expect(b.montoTotal24m).toBeGreaterThanOrEqual(1);
    }
    // El inactivo (BUYER-FX-003) debe quedar fuera.
    expect(r.data.some((b) => b.cardCode === 'BUYER-FX-003')).toBe(false);
  });

  it('listBuyers paginacion limit=1 offset=1', async () => {
    const repo = createBuyerRepository({});
    const r = await repo.listBuyers({ limit: '1', offset: '1' });
    expect(r.data.length).toBe(1);
    expect(r.limit).toBe(1);
    expect(r.offset).toBe(1);
  });

  it('getBuyerByCardCode existente devuelve shape completo', async () => {
    const repo = createBuyerRepository({});
    const s = await repo.getBuyerByCardCode('BUYER-FX-001');
    expect(s).not.toBeNull();
    expect(s?.cardCode).toBe('BUYER-FX-001');
    expect(s?.windows.length).toBeGreaterThanOrEqual(1);
  });

  it('getBuyerByCardCode inexistente devuelve null', async () => {
    const repo = createBuyerRepository({});
    const s = await repo.getBuyerByCardCode('BUYER-FX-999-GHOST');
    expect(s).toBeNull();
  });

  it('getBuyerByCardCode cardCode invalido devuelve null', async () => {
    const repo = createBuyerRepository({});
    expect(await repo.getBuyerByCardCode('')).toBeNull();
    expect(await repo.getBuyerByCardCode('x'.repeat(65))).toBeNull();
  });

  it('upsertBuyer valida shape (Zod)', async () => {
    const repo = createBuyerRepository({});
    const s = await repo.upsertBuyer(FIXTURE_BUYER_STATS[0]!);
    expect(s.cardCode).toBe('BUYER-FX-001');
  });

  it('upsertBuyer rechaza ventanas duplicadas', async () => {
    const repo = createBuyerRepository({});
    const bad = {
      ...FIXTURE_BUYER_STATS[0]!,
      windows: [FIXTURE_BUYER_STATS[0]!.windows[0]!, FIXTURE_BUYER_STATS[0]!.windows[0]!],
    };
    await expect(repo.upsertBuyer(bad)).rejects.toThrow();
  });

  it('deleteBuyer devuelve true para cardCode fixture (no hay db)', async () => {
    const repo = createBuyerRepository({});
    expect(await repo.deleteBuyer('BUYER-FX-001')).toBe(true);
    expect(await repo.deleteBuyer('BUYER-FX-999-GHOST')).toBe(false);
  });
});
