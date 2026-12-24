/**
 * R24 P9 — NotificationsRepository unit tests.
 *
 * El fixture seed (FIXTURE_NOTIFICATIONS) se removio en R24 P9: el repo
 * empieza con array in-memory vacio. El seed-dev-full.ts puebla PG con
 * 3-5 notifs por usuario synth (via idempotency keys estables).
 *
 * Los tests verifican el contrato in-memory (sin db):
 *   - lista vacia al arrancar.
 *   - sendNotification + list reflejan el nuevo registro.
 *   - idempotency (targetUid, idempotencyKey) devuelve el existente.
 */
import { describe, it, expect } from 'vitest';
import { createNotificationsRepository } from '../src/repositories/notifications.repository';

describe('createNotificationsRepository.listNotifications (in-memory, R24 P9)', () => {
  it('lista vacia al arrancar (sin FIXTURE_NOTIFICATIONS hardcoded)', async () => {
    const repo = createNotificationsRepository();
    const r = await repo.listNotifications({});
    expect(r.total).toBe(0);
    expect(r.data).toEqual([]);
  });

  it('despues de sendNotification, list refleja el nuevo', async () => {
    const repo = createNotificationsRepository();
    await repo.sendNotification({
      idempotencyKey: 'u1:k1',
      type: 'generic',
      targetUid: 'uid-target-1',
      fromUid: 'uid-system',
      title: 'Primera',
    });
    const r = await repo.listNotifications({});
    expect(r.total).toBe(1);
    expect(r.data[0]!.targetUid).toBe('uid-target-1');
  });

  it('filtra por targetUid, state, type, channel', async () => {
    const repo = createNotificationsRepository();
    await repo.sendNotification({
      idempotencyKey: 'u1:k1',
      type: 'generic',
      channel: 'in_app',
      targetUid: 'uid-A',
      fromUid: 'uid-sys',
      title: 'A',
    });
    await repo.sendNotification({
      idempotencyKey: 'u2:k1',
      type: 'waitlist_new',
      channel: 'email',
      targetUid: 'uid-B',
      fromUid: 'uid-sys',
      title: 'B',
    });
    expect((await repo.listNotifications({ targetUid: 'uid-A' })).total).toBe(1);
    expect((await repo.listNotifications({ type: 'waitlist_new' })).total).toBe(1);
    expect((await repo.listNotifications({ channel: 'email' })).total).toBe(1);
    expect((await repo.listNotifications({ state: 'queued' })).total).toBe(2);
  });

  it('ordena desc por createdAt', async () => {
    const repo = createNotificationsRepository();
    await repo.sendNotification({
      idempotencyKey: 'k1',
      type: 'generic',
      targetUid: 'uid-t',
      fromUid: 'uid-s',
      title: 'Primera',
    });
    // Delay sintetico para desempatar createdAt isostring.
    await new Promise((r) => setTimeout(r, 2));
    await repo.sendNotification({
      idempotencyKey: 'k2',
      type: 'generic',
      targetUid: 'uid-t',
      fromUid: 'uid-s',
      title: 'Segunda',
    });
    const r = await repo.listNotifications({});
    expect(r.data[0]!.title).toBe('Segunda');
    expect(r.data[1]!.title).toBe('Primera');
  });

  it('paginacion limit=1 reduce data length', async () => {
    const repo = createNotificationsRepository();
    for (let i = 0; i < 3; i += 1) {
      await repo.sendNotification({
        idempotencyKey: `k${i}`,
        type: 'generic',
        targetUid: `uid-${i}`,
        fromUid: 'uid-s',
        title: `n${i}`,
      });
    }
    const r = await repo.listNotifications({ limit: 1 });
    expect(r.data.length).toBe(1);
    expect(r.total).toBe(3);
  });
});

describe('createNotificationsRepository.getById', () => {
  it('devuelve notificacion existente', async () => {
    const repo = createNotificationsRepository();
    const created = await repo.sendNotification({
      idempotencyKey: 'id-k',
      type: 'generic',
      targetUid: 'uid-t',
      fromUid: 'uid-s',
      title: 'Para get',
    });
    const n = await repo.getById(created.notification.id);
    expect(n).not.toBeNull();
    expect(n?.id).toBe(created.notification.id);
  });

  it('devuelve null si no existe', async () => {
    const repo = createNotificationsRepository();
    expect(await repo.getById('notif-xxx-no-existe')).toBeNull();
  });

  it('rechaza id vacio', async () => {
    const repo = createNotificationsRepository();
    expect(await repo.getById('')).toBeNull();
  });

  it('rechaza id > 64 chars', async () => {
    const repo = createNotificationsRepository();
    expect(await repo.getById('x'.repeat(100))).toBeNull();
  });
});

describe('createNotificationsRepository.sendNotification (encolado)', () => {
  it('created=true cuando key es nueva', async () => {
    const repo = createNotificationsRepository();
    const r = await repo.sendNotification({
      idempotencyKey: 'test:unique-key-xyz',
      type: 'generic',
      targetUid: 'uid-target-1',
      fromUid: 'uid-system',
      title: 'Test',
    });
    expect(r.created).toBe(true);
    expect(r.notification.state).toBe('queued');
    expect(r.notification.sentAt).toBeNull();
    expect(r.notification.attempts).toBe(0);
  });

  it('created=false si (targetUid, idempotencyKey) ya existe', async () => {
    const repo = createNotificationsRepository();
    const k = 'test:idempotent-key-' + Math.random();
    const a = await repo.sendNotification({
      idempotencyKey: k,
      type: 'generic',
      targetUid: 'uid-target-2',
      fromUid: 'uid-system',
      title: 'Primera',
    });
    const b = await repo.sendNotification({
      idempotencyKey: k,
      type: 'generic',
      targetUid: 'uid-target-2',
      fromUid: 'uid-system',
      title: 'Segunda (ignorada)',
    });
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    // El segundo intento devuelve el existente (titulo "Primera").
    expect(b.notification.id).toBe(a.notification.id);
    expect(b.notification.title).toBe('Primera');
  });

  it('misma idempotencyKey + distinto targetUid => dos registros distintos', async () => {
    const repo = createNotificationsRepository();
    const k = 'test:same-key-diff-target-' + Math.random();
    const a = await repo.sendNotification({
      idempotencyKey: k,
      type: 'generic',
      targetUid: 'uid-A',
      fromUid: 'uid-system',
      title: 'Para A',
    });
    const b = await repo.sendNotification({
      idempotencyKey: k,
      type: 'generic',
      targetUid: 'uid-B',
      fromUid: 'uid-system',
      title: 'Para B',
    });
    expect(a.created).toBe(true);
    expect(b.created).toBe(true);
    expect(a.notification.id).not.toBe(b.notification.id);
  });

  it('nueva notif aparece en listNotifications', async () => {
    const repo = createNotificationsRepository();
    const before = await repo.listNotifications({});
    await repo.sendNotification({
      idempotencyKey: 'test:appears-' + Math.random(),
      type: 'task_assigned',
      targetUid: 'uid-target-list',
      fromUid: 'uid-system',
      title: 'Nueva',
    });
    const after = await repo.listNotifications({});
    expect(after.total).toBe(before.total + 1);
  });

  it('rechaza type invalido (anti inyeccion)', async () => {
    const repo = createNotificationsRepository();
    await expect(
      repo.sendNotification({
        idempotencyKey: 'x',
        type: 'admin_override' as unknown as 'generic',
        targetUid: 'uid-t',
        fromUid: 'uid-s',
        title: 'T',
      }),
    ).rejects.toThrow();
  });

  it('rechaza title vacio', async () => {
    const repo = createNotificationsRepository();
    await expect(
      repo.sendNotification({
        idempotencyKey: 'x',
        type: 'generic',
        targetUid: 'uid-t',
        fromUid: 'uid-s',
        title: '',
      }),
    ).rejects.toThrow();
  });

  it('acepta channel=in_app con targetEmail=null', async () => {
    const repo = createNotificationsRepository();
    const r = await repo.sendNotification({
      idempotencyKey: 'test:in-app-' + Math.random(),
      type: 'pedido_confirmed',
      channel: 'in_app',
      targetUid: 'uid-in-app',
      fromUid: 'uid-system',
      title: 'in-app notif',
    });
    expect(r.notification.channel).toBe('in_app');
    expect(r.notification.targetEmail).toBeNull();
  });
});
