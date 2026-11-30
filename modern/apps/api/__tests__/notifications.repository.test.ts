import { describe, it, expect } from 'vitest';
import { createNotificationsRepository } from '../src/repositories/notifications.repository';
import { FIXTURE_NOTIFICATIONS } from '@shimano/shared';

describe('createNotificationsRepository.listNotifications (fixtures)', () => {
  it('sin filtros devuelve >0', async () => {
    const repo = createNotificationsRepository();
    const r = await repo.listNotifications({});
    expect(r.total).toBe(FIXTURE_NOTIFICATIONS.length);
  });

  it('ordena desc por createdAt', async () => {
    const repo = createNotificationsRepository();
    const r = await repo.listNotifications({});
    for (let i = 1; i < r.data.length; i++) {
      expect(r.data[i - 1]!.createdAt >= r.data[i]!.createdAt).toBe(true);
    }
  });

  it('filtra por targetUid', async () => {
    const repo = createNotificationsRepository();
    const r = await repo.listNotifications({ targetUid: 'uid-user-vendedor-1' });
    for (const n of r.data) expect(n.targetUid).toBe('uid-user-vendedor-1');
  });

  it('filtra por state=queued', async () => {
    const repo = createNotificationsRepository();
    const r = await repo.listNotifications({ state: 'queued' });
    for (const n of r.data) expect(n.state).toBe('queued');
  });

  it('filtra por state=sent', async () => {
    const repo = createNotificationsRepository();
    const r = await repo.listNotifications({ state: 'sent' });
    for (const n of r.data) expect(n.state).toBe('sent');
  });

  it('filtra por state=skipped', async () => {
    const repo = createNotificationsRepository();
    const r = await repo.listNotifications({ state: 'skipped' });
    for (const n of r.data) expect(n.state).toBe('skipped');
  });

  it('filtra por type=waitlist_new', async () => {
    const repo = createNotificationsRepository();
    const r = await repo.listNotifications({ type: 'waitlist_new' });
    for (const n of r.data) expect(n.type).toBe('waitlist_new');
  });

  it('filtra por channel=email', async () => {
    const repo = createNotificationsRepository();
    const r = await repo.listNotifications({ channel: 'email' });
    for (const n of r.data) expect(n.channel).toBe('email');
  });

  it('paginacion limit=1 reduce data length', async () => {
    const repo = createNotificationsRepository();
    const r = await repo.listNotifications({ limit: 1 });
    expect(r.data.length).toBeLessThanOrEqual(1);
    expect(r.total).toBe(FIXTURE_NOTIFICATIONS.length);
  });
});

describe('createNotificationsRepository.getById', () => {
  it('devuelve notificacion existente', async () => {
    const repo = createNotificationsRepository();
    const n = await repo.getById('notif-1');
    expect(n).not.toBeNull();
    expect(n?.id).toBe('notif-1');
  });

  it('devuelve null si no existe', async () => {
    const repo = createNotificationsRepository();
    expect(await repo.getById('notif-xxx')).toBeNull();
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
