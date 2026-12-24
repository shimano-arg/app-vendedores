import { describe, it, expect, beforeEach } from 'vitest';
import { createNotificationsRepository } from '../../src/repositories/notifications.repository';
import {
  createNotificationsWorker,
  createMockEmailProvider,
} from '../../src/workers/notifications-worker';

/**
 * R18 §10.7 — Worker notifications. Tests comportamiento.
 */

describe('notifications worker — drain queue (R18 §10.7)', () => {
  let repo: ReturnType<typeof createNotificationsRepository>;
  let provider: ReturnType<typeof createMockEmailProvider>;

  beforeEach(() => {
    repo = createNotificationsRepository();
    repo._fixtureReset();
    provider = createMockEmailProvider({ defaultOk: true });
  });

  async function enqueue(
    targetUid: string,
    targetEmail: string | null,
    idempotencyKey: string,
  ): Promise<void> {
    await repo.sendNotification({
      idempotencyKey,
      type: 'generic',
      channel: 'email',
      targetUid,
      targetEmail,
      fromUid: 'sys',
      fromEmail: null,
      title: 'Test',
      body: 'Body',
      payload: null,
    });
  }

  it('drain con 1 queued -> 1 sent + delivered en mock', async () => {
    await enqueue('u1', 'u1@example.com', 'k-1');
    const worker = createNotificationsWorker(repo, provider);
    const r = await worker.tick();
    expect(r.claimed).toBeGreaterThanOrEqual(1);
    expect(r.sent).toBeGreaterThanOrEqual(1);
    expect(provider.delivered.length).toBeGreaterThanOrEqual(1);
  });

  it('idempotency: 2 sendNotification con misma key solo encola 1', async () => {
    const r1 = await repo.sendNotification({
      idempotencyKey: 'k-id-1',
      type: 'generic',
      channel: 'email',
      targetUid: 'u1',
      targetEmail: 'u1@example.com',
      fromUid: 'sys',
      fromEmail: null,
      title: 'T',
      body: 'B',
      payload: null,
    });
    const r2 = await repo.sendNotification({
      idempotencyKey: 'k-id-1',
      type: 'generic',
      channel: 'email',
      targetUid: 'u1',
      targetEmail: 'u1@example.com',
      fromUid: 'sys',
      fromEmail: null,
      title: 'T',
      body: 'B',
      payload: null,
    });
    expect(r1.created).toBe(true);
    expect(r2.created).toBe(false);
    expect(r2.notification.id).toBe(r1.notification.id);
  });

  it('race 10 requests mismo key -> 1 insert 9 skip', async () => {
    const promises = Array.from({ length: 10 }, (_, i) =>
      repo.sendNotification({
        idempotencyKey: 'k-race',
        type: 'generic',
        channel: 'email',
        targetUid: 'u1',
        targetEmail: 'u1@example.com',
        fromUid: 'sys',
        fromEmail: null,
        title: `t${i}`,
        body: 'b',
        payload: null,
      }),
    );
    const results = await Promise.all(promises);
    const created = results.filter((r) => r.created).length;
    const notCreated = results.filter((r) => !r.created).length;
    expect(created).toBe(1);
    expect(notCreated).toBe(9);
    const allIds = new Set(results.map((r) => r.notification.id));
    expect(allIds.size).toBe(1);
  });

  it('missing target email -> failed', async () => {
    await enqueue('u1', null, 'k-missing-mail');
    const worker = createNotificationsWorker(repo, provider);
    const r = await worker.tick();
    expect(r.failed).toBeGreaterThanOrEqual(1);
    expect(r.errors.some((e) => e.message === 'missing_target_email')).toBe(true);
  });

  it('provider error -> deferred (attempts++) hasta max', async () => {
    const errorProvider = createMockEmailProvider({ defaultOk: false });
    await enqueue('u1', 'u1@example.com', 'k-error-1');
    const worker = createNotificationsWorker(repo, errorProvider, { maxAttempts: 2 });
    const r = await worker.tick();
    expect(r.sent).toBe(0);
    // Siempre falla (defaultOk=false) -> con maxAttempts=2 y 1 tick, attempts=1
    // < 2 -> deferred.
    expect(r.deferred + r.failed).toBeGreaterThanOrEqual(1);
  });

  it('channel in_app se marca sent sin email provider', async () => {
    await repo.sendNotification({
      idempotencyKey: 'k-inapp',
      type: 'generic',
      channel: 'in_app',
      targetUid: 'u1',
      targetEmail: null,
      fromUid: 'sys',
      fromEmail: null,
      title: 'T',
      body: 'B',
      payload: null,
    });
    const worker = createNotificationsWorker(repo, provider);
    const r = await worker.tick();
    expect(r.sent).toBe(1);
    expect(provider.delivered.length).toBe(0); // no uso del provider para in_app.
  });

  it('claimQueued vacio -> tick noop', async () => {
    const worker = createNotificationsWorker(repo, provider);
    const r = await worker.tick();
    expect(r.claimed).toBe(0);
    expect(r.sent).toBe(0);
    expect(r.failed).toBe(0);
  });

  it('state transitions: queued -> sent via markSent', async () => {
    const result = await repo.sendNotification({
      idempotencyKey: 'k-ms',
      type: 'generic',
      channel: 'email',
      targetUid: 'u1',
      targetEmail: 'u1@example.com',
      fromUid: 'sys',
      fromEmail: null,
      title: 'T',
      body: 'B',
      payload: null,
    });
    expect(result.notification.state).toBe('queued');
    const sent = await repo.markSent(result.notification.id);
    expect(sent?.state).toBe('sent');
    expect(sent?.attempts).toBe(1);
    expect(sent?.sentAt).toBeTruthy();
  });

  it('state transitions: queued -> failed via markFailed', async () => {
    const result = await repo.sendNotification({
      idempotencyKey: 'k-mf',
      type: 'generic',
      channel: 'email',
      targetUid: 'u1',
      targetEmail: 'u1@example.com',
      fromUid: 'sys',
      fromEmail: null,
      title: 'T',
      body: 'B',
      payload: null,
    });
    const failed = await repo.markFailed(result.notification.id, 3);
    expect(failed?.state).toBe('failed');
    expect(failed?.attempts).toBe(3);
  });
});
