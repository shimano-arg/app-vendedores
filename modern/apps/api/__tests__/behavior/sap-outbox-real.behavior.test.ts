import { describe, it, expect, beforeEach, beforeAll, afterAll } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import type { Pool as PgPool } from 'pg';
import { createSapOutboxRepository } from '../../src/repositories/sap-outbox.repository';
import { createMockSapAdapter } from '../../src/sap/adapter';
import { createRealSapAdapter } from '../../src/sap/adapter-real';
import { createSapOutboxWorker } from '../../src/workers/sap-outbox-worker';

/**
 * R19 Frente B §7 — SAP outbox REAL behavior tests.
 *
 * Doble modo:
 *   - Default (fixture): corre siempre, usa el repo in-memory. Valida la
 *     logica del worker (claim, backoff, reconciliation).
 *   - REQUIRE_PG=1: ademas corre contra PG real (embedded o docker),
 *     valida `FOR UPDATE SKIP LOCKED`, UNIQUE constraints, idempotency
 *     persistida, 2 workers concurrentes, cold-restart.
 *
 * Cobertura:
 *   - 2 workers concurrentes claim distintos registros (SKIP LOCKED).
 *   - Idempotencia: 2 enqueues misma key -> 1 solo registro en PG.
 *   - Restart worker en medio (inflight recovery via inflightTtlMs).
 *   - Ambiguous state handling + alerta via result.ambiguous > 0.
 *   - Backoff exponencial: 3 intentos fallidos -> failed definitivo.
 *   - Reconciliacion por SAP doc_num via onSapResponse().
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIG_DIR = join(__dirname, '..', '..', '..', '..', 'packages', 'db', 'migrations');
const REQUIRE_PG = process.env.REQUIRE_PG === '1';

// Fixture-mode: siempre corre.
describe('SAP outbox REAL worker — fixture mode (R19 §7)', () => {
  let outboxRepo: ReturnType<typeof createSapOutboxRepository>;

  beforeEach(() => {
    outboxRepo = createSapOutboxRepository();
    outboxRepo._fixtureReset();
  });

  it('idempotencia: 2 enqueues misma key -> 1 solo registro', async () => {
    const r1 = await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'pedido:p1:confirmed',
      payload: { v: 1 },
    });
    const r2 = await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'pedido:p1:confirmed',
      payload: { v: 2 },
    });
    expect(r1.created).toBe(true);
    expect(r2.created).toBe(false);
    expect(r1.record.id).toBe(r2.record.id);
    const pending = await outboxRepo.listByState('pending');
    expect(pending.length).toBe(1);
  });

  it('worker tick procesa pending -> acknowledged', async () => {
    const adapter = createMockSapAdapter('success');
    const worker = createSapOutboxWorker({ outboxRepo, adapter });
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k1',
      payload: {},
    });
    const r = await worker.tick();
    expect(r.claimed).toBe(1);
    expect(r.acknowledged).toBe(1);
    expect(r.failed).toBe(0);
    const acked = await outboxRepo.listByState('acknowledged');
    expect(acked.length).toBe(1);
  });

  it('ambiguous backoff exponencial 3 intentos -> failed', async () => {
    const adapter = createMockSapAdapter('ambiguous');
    const worker = createSapOutboxWorker(
      { outboxRepo, adapter },
      { retryDelayMs: 0, maxAttempts: 3 },
    );
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-amb',
      payload: {},
    });
    const r1 = await worker.tick();
    expect(r1.ambiguous).toBe(1);
    const r2 = await worker.tick();
    expect(r2.ambiguous).toBe(1);
    const r3 = await worker.tick();
    // Tercer intento: attempts=3 llega a maxAttempts, va a failed.
    expect(r3.failed).toBe(1);
    const failed = await outboxRepo.listByState('failed');
    expect(failed.length).toBe(1);
    expect(failed[0]!.lastError).toContain('ambiguous_max_attempts');
  });

  it('ambiguous -> success via reconciliation idempotency key', async () => {
    const adapter = createMockSapAdapter('success');
    const worker = createSapOutboxWorker(
      { outboxRepo, adapter },
      { retryDelayMs: 0 },
    );
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-amb-ok',
      payload: {},
    });
    adapter.forceNextMode('ambiguous');
    const r1 = await worker.tick();
    expect(r1.ambiguous).toBe(1);
    const r2 = await worker.tick();
    expect(r2.acknowledged).toBe(1);
  });

  it('reconciliacion por SAP doc_num (onSapResponse por idempotency_key)', async () => {
    const adapter = createMockSapAdapter('ambiguous');
    const worker = createSapOutboxWorker(
      { outboxRepo, adapter },
      { retryDelayMs: 60_000, maxAttempts: 5 },
    );
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-rec',
      payload: {},
    });
    await worker.tick(); // -> ambiguous
    // SAP responde tarde con el docNum.
    const rec = await worker.onSapResponse({
      sapDocNum: 999_123,
      idempotencyKey: 'k-rec',
    });
    expect(rec.matchedByIdempotencyKey).toBe(1);
    const acked = await outboxRepo.listByState('acknowledged');
    expect(acked.length).toBe(1);
    expect(acked[0]!.sapDocNum).toBe(999_123);
  });

  it('error no-retriable -> failed en 1 intento', async () => {
    const adapter = createMockSapAdapter('error');
    const worker = createSapOutboxWorker({ outboxRepo, adapter });
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-err',
      payload: {},
    });
    const r = await worker.tick();
    expect(r.failed).toBe(1);
    const failed = await outboxRepo.listByState('failed');
    expect(failed.length).toBe(1);
  });

  it('adapter-real stub rechaza contract violation (lineas_empty)', async () => {
    const adapter = createRealSapAdapter({ mode: 'real-stub' });
    const resp = await adapter.sendToSAP({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-contract',
      payload: { lineas: [] },
    });
    expect(resp.ok).toBe(false);
    if (!resp.ok) {
      expect(resp.error).toContain('contract_violation');
    }
  });

  it('adapter-real respeta payload con lineas + cardCode OK (contrato R22 /Quotations)', async () => {
    const adapter = createRealSapAdapter({ mode: 'real-stub' });
    const resp = await adapter.sendToSAP({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-contract-ok',
      payload: { cardCode: 'C001', lineas: [{ sku: 'X', qty: 1 }] },
    });
    expect(resp.ok).toBe(true);
    if (resp.ok) {
      expect(resp.response.__adapter).toBe('real-stub');
      // R22: endpoint es /Quotations, canal de idempotencia es NumAtCard.
      expect(resp.response.__endpoint).toBe('/b1s/v1/Quotations');
      expect(resp.response.__idempotencyChannel).toBe('NumAtCard');
    }
  });

  it('introspect reporta sentCount', async () => {
    const adapter = createRealSapAdapter({ mode: 'mock' });
    expect(adapter.introspect().sentCount).toBe(0);
    await adapter.sendToSAP({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-ins',
      payload: {},
    });
    expect(adapter.introspect().sentCount).toBe(1);
  });
});

// PG-mode: solo si REQUIRE_PG=1.
const describePg = REQUIRE_PG ? describe : describe.skip;

describePg('SAP outbox REAL worker — PG mode (R19 §7)', () => {
  let db: Kysely<Database>;
  let pool: PgPool;

  beforeAll(async () => {
    const { Pool } = await import('pg');
    const { createDb } = await import('@shimano/db');
    pool = new Pool({
      host: process.env.POSTGRES_HOST ?? 'localhost',
      port: Number(process.env.POSTGRES_PORT ?? 5432),
      database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
      user: process.env.POSTGRES_USER ?? 'postgres',
      password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
    });
    // Apply migrations.
    const files = readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      const sql = readFileSync(join(MIG_DIR, f), 'utf8');
      await pool.query(sql).catch((err) => {
        // Migrations son idempotentes; si falla una, logeamos y seguimos.
        console.error(`[test] migrate ${f} failed:`, err.message);
      });
    }
    db = createDb({
      host: process.env.POSTGRES_HOST ?? 'localhost',
      port: Number(process.env.POSTGRES_PORT ?? 5432),
      database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
      user: process.env.POSTGRES_USER ?? 'postgres',
      password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
    });
  }, 60_000);

  afterAll(async () => {
    if (db) await db.destroy();
    if (pool) await pool.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM sap_outbox');
  });

  it('PG: 2 workers concurrentes toman registros DISJUNTOS (SKIP LOCKED)', async () => {
    const repo = createSapOutboxRepository({ db });
    // Encolar 10 entries.
    for (let i = 0; i < 10; i += 1) {
      await repo.enqueue({
        aggregateType: 'pedido',
        aggregateId: `p-concurrent-${i}`,
        eventType: 'pedido_confirmed',
        idempotencyKey: `kc-${i}`,
        payload: { i },
      });
    }
    // 2 workers, mismo batch size 5, run en paralelo.
    const adapterA = createMockSapAdapter('success');
    const adapterB = createMockSapAdapter('success');
    const wA = createSapOutboxWorker(
      { outboxRepo: repo, adapter: adapterA, db },
      { batchSize: 5, workerId: 'A' },
    );
    const wB = createSapOutboxWorker(
      { outboxRepo: repo, adapter: adapterB, db },
      { batchSize: 5, workerId: 'B' },
    );
    const [rA, rB] = await Promise.all([wA.tick(), wB.tick()]);
    // Entre los dos, claimed === 10 sin overlaps.
    expect(rA.claimed + rB.claimed).toBe(10);
    // Y ambos acknowledged todo lo que claimed.
    expect(rA.acknowledged + rB.acknowledged).toBe(10);
    const pending = await repo.listByState('pending');
    expect(pending.length).toBe(0);
  });

  it('PG: idempotencia DB — 2 inserts same idempotency_key -> 1 row', async () => {
    const repo = createSapOutboxRepository({ db });
    const r1 = await repo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-idem',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-dedup',
      payload: {},
    });
    const r2 = await repo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-idem',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-dedup',
      payload: {},
    });
    expect(r1.created).toBe(true);
    expect(r2.created).toBe(false);
    const { rows } = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM sap_outbox WHERE idempotency_key='k-dedup'",
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('PG: cold-restart recovery — worker crashea mid-flight, segundo re-claima', async () => {
    const repo = createSapOutboxRepository({ db });
    await repo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-restart',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-restart',
      payload: {},
    });
    // Simulamos crash: forzamos el estado a 'sent' con updated_at viejo
    // Y attempts=1 (el worker que crasheo ya habia incrementado attempts
    // una vez en su claim). R20 Frente B: el worker clasifica un row
    // como `recovered` cuando `rec.attempts > 1` POST-claim; como el
    // nuevo claim suma +1, el row debe entrar al claim con attempts=1
    // para salir con attempts=2 y contar como recovered.
    //
    // CUIDADO: existe el trigger `trg_sap_outbox_updated_at BEFORE UPDATE`
    // que sobrescribe `updated_at = NOW()` en CADA update. Para que el row
    // quede con `updated_at` 10 min atras, deshabilitamos temporalmente el
    // trigger en este scope (SESSION_REPLICATION_ROLE=replica salta todos
    // los triggers de usuario en la sesion).
    await pool.query("SET session_replication_role = 'replica'");
    try {
      await pool.query(
        `UPDATE sap_outbox
            SET state='sent',
                attempts=1,
                updated_at = NOW() - INTERVAL '10 minutes'
          WHERE idempotency_key='k-restart'`,
      );
    } finally {
      await pool.query("SET session_replication_role = 'origin'");
    }
    const adapter = createMockSapAdapter('success');
    const worker = createSapOutboxWorker(
      { outboxRepo: repo, adapter, db },
      { inflightTtlMs: 60_000 }, // 1 min ttl, el row es 10 min old.
    );
    const r = await worker.tick();
    expect(r.claimed).toBe(1);
    expect(r.recovered).toBeGreaterThanOrEqual(1);
    expect(r.acknowledged).toBe(1);
  });

  it('PG: UNIQUE (aggregate_type, aggregate_id, event_type) enforced', async () => {
    await pool.query(
      `INSERT INTO sap_outbox (aggregate_type, aggregate_id, event_type, payload, idempotency_key)
       VALUES ('pedido', 'p-unique', 'pedido_confirmed', '{}'::jsonb, 'kA')`,
    );
    await expect(
      pool.query(
        `INSERT INTO sap_outbox (aggregate_type, aggregate_id, event_type, payload, idempotency_key)
         VALUES ('pedido', 'p-unique', 'pedido_confirmed', '{}'::jsonb, 'kB')`,
      ),
    ).rejects.toThrow();
  });
});
