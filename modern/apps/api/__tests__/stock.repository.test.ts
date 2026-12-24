import { describe, it, expect, beforeEach } from 'vitest';
import {
  createStockRepository,
  InsufficientStockError,
} from '../src/repositories/stock.repository.js';

describe('StockRepository (fixture mode)', () => {
  let repo: ReturnType<typeof createStockRepository>;
  beforeEach(() => {
    repo = createStockRepository();
    repo._fixtureReset();
  });

  describe('getDisponible', () => {
    it('devuelve libre del SKU fixture', async () => {
      expect(await repo.getDisponible('SKU-DEMO-001')).toBe(50);
      expect(await repo.getDisponible('SKU-DEMO-002')).toBe(10);
      expect(await repo.getDisponible('SKU-DEMO-003')).toBe(0);
    });

    it('SKU inexistente → 0', async () => {
      expect(await repo.getDisponible('SKU-UNKNOWN')).toBe(0);
    });

    it('acepta deposito explícito (fixture usa dep 11)', async () => {
      expect(await repo.getDisponible('SKU-DEMO-001', '11')).toBe(50);
    });
  });

  describe('getLevels', () => {
    it('devuelve shape completo', async () => {
      const levels = await repo.getLevels('SKU-DEMO-001');
      expect(levels).toMatchObject({
        sku: 'SKU-DEMO-001',
        deposito: '11',
        libre: 50,
        reservado: 0,
      });
    });

    it('null para SKU inexistente', async () => {
      expect(await repo.getLevels('SKU-UNKNOWN')).toBeNull();
    });
  });

  describe('reserve', () => {
    it('decrementa libre e incrementa reservado', async () => {
      await repo.reserve('SKU-DEMO-001', '11', 10);
      const l = await repo.getLevels('SKU-DEMO-001');
      expect(l?.libre).toBe(40);
      expect(l?.reservado).toBe(10);
    });

    it('rechaza qty <= 0', async () => {
      await expect(repo.reserve('SKU-DEMO-001', '11', 0)).rejects.toThrow();
      await expect(repo.reserve('SKU-DEMO-001', '11', -5)).rejects.toThrow();
    });

    it('InsufficientStockError cuando libre < qty', async () => {
      await expect(repo.reserve('SKU-DEMO-003', '11', 1)).rejects.toBeInstanceOf(
        InsufficientStockError,
      );
    });

    it('error expone sku + requested + available', async () => {
      try {
        await repo.reserve('SKU-DEMO-005', '11', 100);
        expect.fail('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(InsufficientStockError);
        if (err instanceof InsufficientStockError) {
          expect(err.sku).toBe('SKU-DEMO-005');
          expect(err.requested).toBe(100);
          expect(err.available).toBe(3);
        }
      }
    });
  });

  describe('release', () => {
    it('devuelve al libre lo reservado', async () => {
      await repo.reserve('SKU-DEMO-001', '11', 20);
      await repo.release('SKU-DEMO-001', '11', 20);
      const l = await repo.getLevels('SKU-DEMO-001');
      expect(l?.libre).toBe(50);
      expect(l?.reservado).toBe(0);
    });

    it('rechaza si qty > reservado', async () => {
      await expect(repo.release('SKU-DEMO-001', '11', 10)).rejects.toThrow();
    });
  });

  describe('commitDelivery', () => {
    it('saca del reservado sin tocar libre', async () => {
      await repo.reserve('SKU-DEMO-001', '11', 5);
      await repo.commitDelivery('SKU-DEMO-001', '11', 3);
      const l = await repo.getLevels('SKU-DEMO-001');
      expect(l?.libre).toBe(45); // libre no cambia tras entrega.
      expect(l?.reservado).toBe(2);
    });

    it('rechaza si qty > reservado', async () => {
      await expect(repo.commitDelivery('SKU-DEMO-001', '11', 1)).rejects.toThrow();
    });
  });

  describe('_fixtureSet', () => {
    it('inyecta nuevos niveles', () => {
      repo._fixtureSet('SKU-NEW', { libre: 999, reservado: 0, libreTransito: 0 });
      return repo.getDisponible('SKU-NEW').then((d) => expect(d).toBe(999));
    });

    it('override parcial', async () => {
      repo._fixtureSet('SKU-DEMO-001', { libre: 1 });
      expect(await repo.getDisponible('SKU-DEMO-001')).toBe(1);
    });
  });
});
