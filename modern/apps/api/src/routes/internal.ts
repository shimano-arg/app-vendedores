import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { AuthVariables } from '../middleware/auth.js';
import { requireServiceToken } from '../middleware/service-token.js';
import { createPedidosTxRepository } from '../repositories/pedidos-tx.repository.js';
import { createWaitlistRepository } from '../repositories/waitlist.repository.js';
import { createNotificationsRepository } from '../repositories/notifications.repository.js';
import { createBackorderRepository } from '../repositories/backorder.repository.js';
import { createStockRepository } from '../repositories/stock.repository.js';
import { createSapOutboxRepository } from '../repositories/sap-outbox.repository.js';
import { createAutoConfirmWorker } from '../workers/auto-confirm-worker.js';
import { createWaitlistTtlWorker } from '../workers/waitlist-ttl-worker.js';
import { createAsigTtlWorker } from '../workers/asig-ttl-worker.js';
import { createBoAsigFifoWorker } from '../workers/bo-asig-fifo-worker.js';
import {
  createNotificationsWorker,
  createMockEmailProvider,
} from '../workers/notifications-worker.js';
import { createSapOutboxWorker } from '../sap/outbox-worker.js';
import { getSapAdapter } from '../sap/adapter.js';
import { getDb, getDbR14 } from '../db.js';

/**
 * R18 Frente C — Endpoints internos (sin JWT usuario).
 *
 * Autenticados con header `X-Service-Token`. Disparados por Cloud Scheduler
 * o workers batch. Nunca expuestos a clientes humanos.
 *
 * Endpoints:
 *   POST /internal/auto-confirm/run          §10.1
 *   POST /internal/waitlist-ttl/run          §10.2
 *   POST /internal/asig-ttl/run              R24 P11.H
 *   POST /internal/bo-asig-fifo/run          §10.3
 *   POST /internal/notifications/drain       §10.7
 *   POST /internal/sap-outbox/drain          §9
 *   POST /internal/sap-outbox/reconcile      §9
 */

export const internalRoute = new Hono<{ Variables: AuthVariables }>();
internalRoute.use('/internal/*', requireServiceToken);

// ------------------------------------------------------------
// §10.1 — Auto-confirm
// ------------------------------------------------------------
const autoConfirmSchema = z.object({
  olderMinutes: z.number().int().positive().max(1440).optional(),
  limit: z.number().int().positive().max(1000).optional(),
  enabled: z.boolean().optional(),
  syncBatchId: z.string().max(128).optional(),
});

internalRoute.post(
  '/internal/auto-confirm/run',
  zValidator('json', autoConfirmSchema),
  async (c) => {
    const opts = c.req.valid('json');
    const sapOutboxRepo = createSapOutboxRepository();
    const pedidosTxRepo = createPedidosTxRepository({ sapOutboxRepo });
    const worker = createAutoConfirmWorker(pedidosTxRepo);
    const result = await worker.tick(opts);
    return c.json(result);
  },
);

// ------------------------------------------------------------
// §10.2 — Waitlist TTL
// ------------------------------------------------------------
const waitlistTtlSchema = z.object({
  olderDays: z.number().int().positive().max(365).optional(),
  limit: z.number().int().positive().max(1000).optional(),
  dryRun: z.boolean().optional(),
});

internalRoute.post(
  '/internal/waitlist-ttl/run',
  zValidator('json', waitlistTtlSchema),
  async (c) => {
    const opts = c.req.valid('json');
    const waitlistRepo = createWaitlistRepository();
    const notificationsRepo = createNotificationsRepository({ db: getDb() });
    const worker = createWaitlistTtlWorker(waitlistRepo, notificationsRepo);
    const result = await worker.tick(opts);
    return c.json(result);
  },
);

// ------------------------------------------------------------
// R24 P11.H — ASIG TTL 60d
// ------------------------------------------------------------
const asigTtlSchema = z.object({
  ttlDays: z.number().int().positive().max(365).optional(),
  limit: z.number().int().positive().max(1000).optional(),
  dryRun: z.boolean().optional(),
});

internalRoute.post(
  '/internal/asig-ttl/run',
  zValidator('json', asigTtlSchema),
  async (c) => {
    const opts = c.req.valid('json');
    const db = getDbR14();
    // No fallback a fixtures: un TTL escribe estado y libera stock, por lo
    // que sin PG verificable debe fallar cerrado y reintentarse.
    if (!db) {
      return c.json({ error: 'asig_ttl_requires_pg', retryable: true }, 503);
    }
    const stockRepo = createStockRepository({ db });
    const worker = createAsigTtlWorker({ db, stockRepo });
    const result = await worker.tick(opts);
    return c.json(result);
  },
);

// ------------------------------------------------------------
// §10.3 — BO -> ASIG FIFO
// ------------------------------------------------------------
const boAsigFifoSchema = z.object({
  sku: z.string().min(1).max(64),
  newStockQty: z.number().int().positive().max(10_000_000),
  deposito: z.string().max(32).optional(),
});

internalRoute.post(
  '/internal/bo-asig-fifo/run',
  zValidator('json', boAsigFifoSchema),
  async (c) => {
    const opts = c.req.valid('json');
    const backorderRepo = createBackorderRepository({ db: getDbR14() });
    const stockRepo = createStockRepository();
    const worker = createBoAsigFifoWorker(backorderRepo, stockRepo);
    const result = await worker.tick(opts);
    return c.json(result);
  },
);

// ------------------------------------------------------------
// §10.7 — Notifications drain
// ------------------------------------------------------------
const notificationsDrainSchema = z.object({
  batchSize: z.number().int().positive().max(500).optional(),
  maxAttempts: z.number().int().positive().max(32).optional(),
});

internalRoute.post(
  '/internal/notifications/drain',
  zValidator('json', notificationsDrainSchema),
  async (c) => {
    const opts = c.req.valid('json');
    const repo = createNotificationsRepository({ db: getDb() });
    const provider = createMockEmailProvider({ defaultOk: true });
    const worker = createNotificationsWorker(repo, provider, opts);
    const result = await worker.tick();
    return c.json(result);
  },
);

// ------------------------------------------------------------
// §9 — SAP outbox drain + reconcile
// ------------------------------------------------------------
const sapOutboxSchema = z.object({
  batchSize: z.number().int().positive().max(200).optional(),
  maxAttempts: z.number().int().positive().max(32).optional(),
  retryDelayMs: z.number().int().nonnegative().max(3_600_000).optional(),
});

internalRoute.post(
  '/internal/sap-outbox/drain',
  zValidator('json', sapOutboxSchema),
  async (c) => {
    const opts = c.req.valid('json');
    const outboxRepo = createSapOutboxRepository();
    const adapter = getSapAdapter();
    const worker = createSapOutboxWorker(outboxRepo, adapter, opts);
    const result = await worker.tick();
    return c.json(result);
  },
);

internalRoute.post(
  '/internal/sap-outbox/reconcile',
  zValidator(
    'json',
    sapOutboxSchema.extend({
      olderThanMs: z.number().int().positive().max(24 * 60 * 60 * 1000).optional(),
    }),
  ),
  async (c) => {
    const opts = c.req.valid('json');
    const outboxRepo = createSapOutboxRepository();
    const adapter = getSapAdapter();
    const worker = createSapOutboxWorker(outboxRepo, adapter, opts);
    const result = await worker.reconcile(opts.olderThanMs);
    return c.json(result);
  },
);

// Health para asegurar que requireServiceToken funciona end-to-end.
internalRoute.get('/internal/healthz', (c) =>
  c.json({ ok: true, module: 'internal', ts: new Date().toISOString() }),
);
