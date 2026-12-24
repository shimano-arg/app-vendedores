import { beforeEach, describe, expect, it } from 'vitest';
import { createStockRepository } from '../../src/repositories/stock.repository';
import { createAsigRepository } from '../../src/repositories/asig.repository';
import { lineReservesStockFisico, shouldExpire } from '../../src/rules/asig-ttl';
import { createAsigTtlWorker } from '../../src/workers/asig-ttl-worker';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

type State = 'activo' | 'expired' | 'released';
type Row = {
  id: string;
  pedido_id: string;
  pedido_linea_id: string;
  sku: string;
  deposito: string;
  qty_asignada: number;
  qty_entregada: number;
  assigned_at: Date;
  released_at: Date | null;
  state: State;
  expired_at: Date | null;
};

function isoFromSql(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  const raw = (value as { toOperationNode?: () => unknown } | null)?.toOperationNode?.();
  const text = raw ? JSON.stringify(raw) : '';
  return text.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/)?.[0];
}

function createDb(initial: Row[]) {
  const rows = new Map(initial.map((row) => [row.id, { ...row }]));
  const logs: Array<{ asig_id: string; expired_at: Date }> = [];

  function query(table: string) {
    const predicates: Array<(row: Row) => boolean> = [];
    let limit = Number.POSITIVE_INFINITY;
    const chain: any = {
      select: () => chain,
      selectAll: () => chain,
      where(column: string, op: string, value: unknown) {
        if (column === 'state' && op === '=') predicates.push((row) => row.state === value);
        if (column === 'released_at' && op === 'is') {
          predicates.push((row) => value === null ? row.released_at === null : row.released_at !== null);
        }
        if (column === 'id' && op === '=') predicates.push((row) => row.id === value);
        if (column === 'assigned_at' && op === '<=') {
          const cutoff = isoFromSql(value);
          if (!cutoff) throw new Error('test_harness_missing_cutoff');
          predicates.push((row) => row.assigned_at <= new Date(cutoff));
        }
        return chain;
      },
      forUpdate: () => chain,
      orderBy: () => chain,
      limit(value: number) {
        limit = value;
        return chain;
      },
      async execute() {
        if (table === 'asig_ttl_log') return [];
        return Array.from(rows.values()).filter((row) => predicates.every((test) => test(row))).slice(0, limit);
      },
      async executeTakeFirst() {
        return (await chain.execute())[0];
      },
    };
    return chain;
  }

  function update() {
    let id: string | undefined;
    let state: State | undefined;
    let values: Partial<Row> = {};
    const chain: any = {
      set(next: Partial<Row>) {
        values = next;
        return chain;
      },
      where(column: string, _op: string, value: unknown) {
        if (column === 'id') id = String(value);
        if (column === 'state') state = value as State;
        return chain;
      },
      async execute() {
        const row = id ? rows.get(id) : undefined;
        if (!row || (state && row.state !== state)) return [];
        const next = { ...row, ...values } as Row;
        if (next.qty_entregada > next.qty_asignada) throw new Error('qty_balance');
        rows.set(next.id, next);
        return [];
      },
    };
    return chain;
  }

  function insert() {
    let values: { asig_id: string; expired_at: string } | undefined;
    const chain: any = {
      values(next: typeof values) {
        values = next;
        return chain;
      },
      onConflict: () => chain,
      async executeTakeFirst() {
        const expiredAt = new Date(values!.expired_at);
        const duplicate = logs.some((log) => log.asig_id === values!.asig_id && log.expired_at.getTime() === expiredAt.getTime());
        if (!duplicate) logs.push({ asig_id: values!.asig_id, expired_at: expiredAt });
        return { numInsertedOrUpdatedRows: duplicate ? 0n : 1n };
      },
    };
    return chain;
  }

  const db: any = {
    selectFrom: query,
    updateTable: update,
    insertInto: insert,
    transaction() {
      return {
        async execute<T>(fn: (trx: any) => Promise<T>): Promise<T> {
          const rowsBefore = new Map(Array.from(rows.entries()).map(([id, row]) => [id, { ...row }]));
          const logsBefore = logs.slice();
          try {
            return await fn(db);
          } catch (error) {
            rows.clear();
            for (const [id, row] of rowsBefore) rows.set(id, row);
            logs.splice(0, logs.length, ...logsBefore);
            throw error;
          }
        },
      };
    },
  };
  return { db, rows, logs };
}

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: 'asig-1',
    pedido_id: 'pedido-1',
    pedido_linea_id: 'linea-1',
    sku: 'SKU-DEMO-001',
    deposito: '11',
    qty_asignada: 5,
    qty_entregada: 0,
    assigned_at: daysAgo(61),
    released_at: null,
    state: 'activo',
    expired_at: null,
    ...overrides,
  };
}

describe('REC-03 — TTL ASIG recuperado', () => {
  it('mantiene los dos relojes: 7d soft y 60d hard', () => {
    expect(lineReservesStockFisico({ asig_at: daysAgo(7), state: 'activo' }, NOW)).toBe(true);
    expect(lineReservesStockFisico({ asig_at: daysAgo(8), state: 'activo' }, NOW)).toBe(false);
    expect(shouldExpire({ asig_at: daysAgo(60), state: 'activo' }, NOW)).toBe(false);
    expect(shouldExpire({ asig_at: daysAgo(61), state: 'activo' }, NOW)).toBe(true);
  });

  it('release manual deja de exponer la reserva como bloqueante', async () => {
    const stockRepo = createStockRepository();
    stockRepo._fixtureReset();
    const asigRepo = createAsigRepository({ stockRepo });
    asigRepo._fixtureReset();
    const assigned = await asigRepo.assign({
      pedidoId: 'pedido-1',
      pedidoLineaId: 'linea-1',
      sku: 'SKU-DEMO-001',
      qty: 2,
      byUserId: 'admin-1',
      isAdmin: true,
    });
    await asigRepo.release(assigned.id, { isAdmin: true });
    expect(await asigRepo.listActiveReservingStock({ now: NOW })).toHaveLength(0);
    expect(await stockRepo.getLevels('SKU-DEMO-001')).toMatchObject({ libre: 50, reservado: 0 });
  });

  describe('worker hard TTL', () => {
    let stockRepo: ReturnType<typeof createStockRepository>;

    beforeEach(() => {
      stockRepo = createStockRepository();
      stockRepo._fixtureReset();
      stockRepo._fixtureSet('SKU-DEMO-001', { libre: 45, reservado: 5 });
    });

    it('expira, libera solo lo pendiente, conserva cantidades e idempotencia', async () => {
      const h = createDb([row({ qty_entregada: 2 })]);
      const worker = createAsigTtlWorker({ db: h.db, stockRepo });

      const first = await worker.tick({ now: NOW });
      expect(first.expired).toHaveLength(1);
      expect(first.expired[0]?.qty).toBe(3);
      expect(h.rows.get('asig-1')?.state).toBe('expired');
      expect(h.rows.get('asig-1')?.qty_asignada).toBe(5);
      expect(h.rows.get('asig-1')?.qty_entregada).toBe(2);
      expect(h.logs).toHaveLength(1);
      expect(await stockRepo.getLevels('SKU-DEMO-001')).toMatchObject({ libre: 48, reservado: 2 });

      const second = await worker.tick({ now: NOW });
      expect(second.scanned).toBe(0);
      expect(second.expired).toHaveLength(0);
      expect(h.logs).toHaveLength(1);
      expect(await stockRepo.getLevels('SKU-DEMO-001')).toMatchObject({ libre: 48, reservado: 2 });
    });

    it('no vuelve a tomar una reserva liberada aunque state histórico sea activo', async () => {
      const h = createDb([row({ released_at: daysAgo(1) })]);
      const worker = createAsigTtlWorker({ db: h.db, stockRepo });
      const result = await worker.tick({ now: NOW });
      expect(result.scanned).toBe(0);
      expect(h.rows.get('asig-1')?.state).toBe('activo');
      expect(h.logs).toHaveLength(0);
    });

    it('si no puede liberar el snapshot, revierte el cambio y deja reintento', async () => {
      const h = createDb([row()]);
      const failingStock = { release: async () => { throw new Error('snapshot_desactualizado'); } } as unknown as ReturnType<typeof createStockRepository>;
      const worker = createAsigTtlWorker({ db: h.db, stockRepo: failingStock });
      const result = await worker.tick({ now: NOW });
      expect(result.expired).toHaveLength(0);
      expect(result.errors[0]?.message).toContain('snapshot_desactualizado');
      expect(h.rows.get('asig-1')?.state).toBe('activo');
      expect(h.logs).toHaveLength(0);
    });

    it('dry-run informa candidatas sin mutar estado, stock ni auditoría', async () => {
      const h = createDb([row()]);
      const worker = createAsigTtlWorker({ db: h.db, stockRepo });
      const result = await worker.tick({ now: NOW, dryRun: true });
      expect(result.expired).toHaveLength(1);
      expect(h.rows.get('asig-1')?.state).toBe('activo');
      expect(h.logs).toHaveLength(0);
      expect(await stockRepo.getLevels('SKU-DEMO-001')).toMatchObject({ libre: 45, reservado: 5 });
    });
  });
});
