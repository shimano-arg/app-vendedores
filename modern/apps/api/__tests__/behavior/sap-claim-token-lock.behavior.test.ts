import { describe, it, expect, beforeEach, beforeAll, afterAll } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import type { Pool as PgPool } from 'pg';
import { createSapOutboxRepository } from '../../src/repositories/sap-outbox.repository';
import { createMockSapAdapter } from '../../src/sap/adapter';
import { createSapOutboxWorker } from '../../src/workers/sap-outbox-worker';

/**
 * R24 P1.B — SAP claim_token lock behavior.
 *
 * Valida que:
 *   [L1] En fixture-mode, dos workers consecutivos sobre el mismo repo
 *        no pueden reclamar el mismo row: el primero gana el claim y el
 *        segundo ve `claim_token IS NOT NULL` -> lo salta.
 *   [L2] Dos workers paralelos (Promise.all) sobre el mismo batch
 *        toman subsets disjuntos (compat con FOR UPDATE SKIP LOCKED).
 *   [L3] El claim_token y claim_expires_at quedan grabados en el row
 *        reclamado y son observables via listByState('sent').
 *   [L4] markAcknowledged con token valido limpia claim_* al cerrar
 *        OK; con token invalido retorna null (ownership_mismatch).
 *
 * El modo PG real corre solo con REQUIRE_PG=1 (patron existente). No
 * hace POSTs a SAP: usa mockSapAdapter.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIG_DIR = join(__dirname, '..', '..', '..', '..', 'packages', 'db', 'migrations');
const REQUIRE_PG = process.env.REQUIRE_PG === '1';

// PG BIGINT como number (consistente con sap-9-scenarios-pg).
pg.types.setTypeParser(20, (v: string) => parseInt(v, 10));

describe('R24 P1.B — claim_token lock (fixture mode)', () => {
  let outboxRepo: ReturnType<typeof createSapOutboxRepository>;

  beforeEach(() => {
    outboxRepo = createSapOutboxRepository();
    outboxRepo._fixtureReset();
  });

  it('[L1] 2 workers consecutivos: segundo ve claim_token y no retoma', async () => {
    // Encolamos 3 rows.
    for (let i = 0; i < 3; i += 1) {
      await outboxRepo.enqueue({
        aggregateType: 'pedido',
        aggregateId: `p-L1-${i}`,
        eventType: 'pedido_confirmed',
        idempotencyKey: `k-L1-${i}`,
        payload: { i },
      });
    }
    // Worker A toma los 3 pero NO cierra (simulamos que quedo sendo).
    // Para eso usamos claimPending directamente (sin workerTick full).
    const claimedA = await outboxRepo.claimPending(10, {
      token: '11111111-1111-4111-8111-111111111111',
      ttlMs: 60_000,
      workerId: 'A',
    });
    expect(claimedA.length).toBe(3);
    for (const rec of claimedA) {
      expect(rec.claimToken).toBe('11111111-1111-4111-8111-111111111111');
      expect(rec.claimWorkerId).toBe('A');
    }
    // Worker B intenta reclamar: NO debe tomar nada (todos tokenizados).
    const claimedB = await outboxRepo.claimPending(10, {
      token: '22222222-2222-4222-8222-222222222222',
      ttlMs: 60_000,
      workerId: 'B',
    });
    expect(claimedB.length).toBe(0);
  });

  it('[L2] 2 workers en paralelo sobre 10 rows toman subsets disjuntos', async () => {
    for (let i = 0; i < 10; i += 1) {
      await outboxRepo.enqueue({
        aggregateType: 'pedido',
        aggregateId: `p-L2-${i}`,
        eventType: 'pedido_confirmed',
        idempotencyKey: `k-L2-${i}`,
        payload: { i },
      });
    }
    const adapterA = createMockSapAdapter('success');
    const adapterB = createMockSapAdapter('success');
    const wA = createSapOutboxWorker(
      { outboxRepo, adapter: adapterA },
      { batchSize: 5, workerId: 'A', claimTokenTtlMs: 60_000 },
    );
    const wB = createSapOutboxWorker(
      { outboxRepo, adapter: adapterB },
      { batchSize: 5, workerId: 'B', claimTokenTtlMs: 60_000 },
    );
    const [rA, rB] = await Promise.all([wA.tick(), wB.tick()]);
    // En fixture puro, ambos pueden competir por el mismo lote pero la
    // filter `claim_token IS NULL` + el SET imperativo evitan overlap.
    // Lo importante: el total reclamado es <= 10 y >= 1 por uno de ellos,
    // y acknowledged = claimed por worker (adapter success).
    expect(rA.claimed + rB.claimed).toBeLessThanOrEqual(10);
    expect(rA.acknowledged).toBe(rA.claimed);
    expect(rB.acknowledged).toBe(rB.claimed);
    // Sumados, no superan las 10 filas (no hay doble procesamiento).
    const acked = await outboxRepo.listByState('acknowledged');
    expect(acked.length).toBe(rA.acknowledged + rB.acknowledged);
    expect(acked.length).toBeLessThanOrEqual(10);
    // Y todos los acked tienen claim_* limpios (markAcknowledged borra).
    for (const r of acked) {
      expect(r.claimToken).toBeNull();
      expect(r.claimExpiresAt).toBeNull();
      expect(r.claimWorkerId).toBeNull();
    }
  });

  it('[L3] el claim graba token + expires_at observables en state=sent', async () => {
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-L3',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-L3',
      payload: {},
    });
    const claimed = await outboxRepo.claimPending(1, {
      token: '33333333-3333-4333-8333-333333333333',
      ttlMs: 30_000,
      workerId: 'W1',
    });
    expect(claimed.length).toBe(1);
    const sent = await outboxRepo.listByState('sent');
    expect(sent.length).toBe(1);
    expect(sent[0]!.claimToken).toBe('33333333-3333-4333-8333-333333333333');
    expect(sent[0]!.claimWorkerId).toBe('W1');
    expect(sent[0]!.claimExpiresAt).toBeTruthy();
    // claim_expires_at es un ISO string posterior a ahora.
    const expiresAt = new Date(sent[0]!.claimExpiresAt!).getTime();
    expect(expiresAt).toBeGreaterThan(Date.now() - 1000);
    expect(expiresAt).toBeLessThan(Date.now() + 60_000);
  });

  it('[L4] markAcknowledged con token invalido devuelve null (ownership_mismatch)', async () => {
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-L4',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-L4',
      payload: {},
    });
    const claimed = await outboxRepo.claimPending(1, {
      token: '44444444-4444-4444-8444-444444444444',
      ttlMs: 60_000,
      workerId: 'A',
    });
    expect(claimed.length).toBe(1);
    const id = claimed[0]!.id;
    // Ack con token WRONG -> null.
    const nullAck = await outboxRepo.markAcknowledged(
      id,
      5000,
      { result: 'ok' },
      'wrong-token',
    );
    expect(nullAck).toBeNull();
    // Row sigue en 'sent' con su token original.
    const stillSent = await outboxRepo.getById(id);
    expect(stillSent?.state).toBe('sent');
    expect(stillSent?.claimToken).toBe('44444444-4444-4444-8444-444444444444');
    // Ack con el token correcto -> OK, limpia claim_*.
    const okAck = await outboxRepo.markAcknowledged(
      id,
      5000,
      { result: 'ok' },
      '44444444-4444-4444-8444-444444444444',
    );
    expect(okAck).not.toBeNull();
    expect(okAck?.state).toBe('acknowledged');
    expect(okAck?.claimToken).toBeNull();
    expect(okAck?.claimExpiresAt).toBeNull();
  });
});

// PG-mode: solo con REQUIRE_PG=1.
const describePg = REQUIRE_PG ? describe : describe.skip;
describePg('R24 P1.B — claim_token lock (PG mode)', () => {
  let db: Kysely<Database>;
  let pool: PgPool;

  let embedded: any | null = null;
  let embeddedDataDir: string | null = null;

  beforeAll(async () => {
    const { Pool } = await import('pg');
    const { createDb } = await import('@shimano/db');

    const hasExternalHost =
      !!process.env.POSTGRES_HOST || !!process.env.TEST_DATABASE_URL;

    let pgHost = process.env.POSTGRES_HOST ?? 'localhost';
    let pgPort = Number(process.env.POSTGRES_PORT ?? 5432);
    let pgDb = process.env.POSTGRES_DB ?? 'shimano_vendedores';
    let pgUser = process.env.POSTGRES_USER ?? 'postgres';
    let pgPass = process.env.POSTGRES_PASSWORD ?? 'change_me_local_only';

    if (!hasExternalHost) {
      const { mkdtempSync } = await import('node:fs');
      const { tmpdir } = await import('node:os');
      const { join: joinp } = await import('node:path');

      const mod: any = await import('embedded-postgres').catch(() => null);
      if (mod?.default) {
        const EmbeddedPostgres = mod.default;
        embeddedDataDir = mkdtempSync(joinp(tmpdir(), 'sap-claim-lock-'));
        const port = 57_800 + Math.floor(Math.random() * 500);
        embedded = new EmbeddedPostgres({
          databaseDir: embeddedDataDir,
          user: 'postgres',
          password: 'change_me_local_only',
          port,
          persistent: false,
          initdbFlags: ['--encoding=UTF8', '--locale=C', '--lc-ctype=C'],
        });
        await embedded.initialise();
        await embedded.start();
        await embedded.createDatabase('shimano_claim_lock');
        pgHost = '127.0.0.1';
        pgPort = port;
        pgDb = 'shimano_claim_lock';
        pgUser = 'postgres';
        pgPass = 'change_me_local_only';
      } else {
        throw new Error(
          'REQUIRE_PG=1 pero embedded-postgres no disponible y POSTGRES_HOST no seteado.',
        );
      }
    }

    pool = new Pool({ host: pgHost, port: pgPort, database: pgDb, user: pgUser, password: pgPass });
    const files = readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      const sqlText = readFileSync(join(MIG_DIR, f), 'utf8');
      try {
        await pool.query(sqlText);
      } catch (err) {
        if (f.includes('032_sap_outbox') || f.includes('039_sap_outbox')) {
          throw new Error(`Migracion critica ${f} fallo: ${err}`);
        }
      }
    }
    db = createDb({ host: pgHost, port: pgPort, database: pgDb, user: pgUser, password: pgPass });
  }, 180_000);

  afterAll(async () => {
    try { if (db) await db.destroy(); } catch { /* ignore */ }
    try { if (pool) await pool.end(); } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 300));
    try { if (embedded) await embedded.stop(); } catch { /* ignore */ }
    if (embeddedDataDir) {
      try {
        const { rmSync, existsSync } = await import('node:fs');
        if (existsSync(embeddedDataDir)) rmSync(embeddedDataDir, { recursive: true, force: true });
      } catch { /* ignore */ }
    }
  }, 60_000);

  beforeEach(async () => {
    await pool.query('DELETE FROM sap_outbox');
  });

  it('[PG-L1] constraint chk_claim_token_paired rechaza desbalance', async () => {
    // INSERT con token pero sin expires_at debe fallar.
    await expect(
      pool.query(
        `INSERT INTO sap_outbox
           (aggregate_type, aggregate_id, event_type, payload,
            idempotency_key, claim_token, claim_expires_at)
         VALUES ('pedido','p-pg-L1','pedido_confirmed','{}'::jsonb,
                 'k-pg-L1','55555555-5555-4555-8555-555555555555', NULL)`,
      ),
    ).rejects.toThrow(/chk_claim_token_paired/);
  });

  it('[PG-L2] 2 workers paralelos: SKIP LOCKED + claim_token IS NULL → disjoint', async () => {
    const repo = createSapOutboxRepository({ db });
    for (let i = 0; i < 10; i += 1) {
      await repo.enqueue({
        aggregateType: 'pedido',
        aggregateId: `p-pg-L2-${i}`,
        eventType: 'pedido_confirmed',
        idempotencyKey: `kpg-L2-${i}`,
        payload: { i },
      });
    }
    const adapterA = createMockSapAdapter('success');
    const adapterB = createMockSapAdapter('success');
    const wA = createSapOutboxWorker(
      { outboxRepo: repo, adapter: adapterA, db },
      { batchSize: 5, workerId: 'A', claimTokenTtlMs: 60_000 },
    );
    const wB = createSapOutboxWorker(
      { outboxRepo: repo, adapter: adapterB, db },
      { batchSize: 5, workerId: 'B', claimTokenTtlMs: 60_000 },
    );
    const [rA, rB] = await Promise.all([wA.tick(), wB.tick()]);
    expect(rA.claimed + rB.claimed).toBe(10);
    expect(rA.acknowledged + rB.acknowledged).toBe(10);
    // Todos acked tienen claim limpio.
    const { rows } = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM sap_outbox WHERE state='acknowledged' AND claim_token IS NULL",
    );
    expect(rows[0]?.n).toBe(10);
  });
});
