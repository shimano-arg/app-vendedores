import { describe, it, expect } from 'vitest';
import {
  NotificationSchema,
  NotificationCreateInputSchema,
  NotificationListQuerySchema,
  NotificationListResponseSchema,
  NotificationSendResponseSchema,
  NotificationChannelSchema,
  NotificationTypeSchema,
  NotificationStateSchema,
  NotificationPayloadSchema,
  FIXTURE_NOTIFICATIONS,
} from '../src/index';

describe('NotificationSchema', () => {
  it('acepta las notifs sinteticas del fixture', () => {
    for (const n of FIXTURE_NOTIFICATIONS) {
      expect(NotificationSchema.safeParse(n).success).toBe(true);
    }
  });

  it('rechaza title vacio', () => {
    const n = { ...FIXTURE_NOTIFICATIONS[0]!, title: '' };
    expect(NotificationSchema.safeParse(n).success).toBe(false);
  });

  it('rechaza title > 256 chars', () => {
    const n = { ...FIXTURE_NOTIFICATIONS[0]!, title: 'x'.repeat(257) };
    expect(NotificationSchema.safeParse(n).success).toBe(false);
  });

  it('rechaza targetEmail no-email', () => {
    const n = { ...FIXTURE_NOTIFICATIONS[0]!, targetEmail: 'no-es-email' };
    expect(NotificationSchema.safeParse(n).success).toBe(false);
  });

  it('acepta targetEmail null (ej. in-app only)', () => {
    const n = { ...FIXTURE_NOTIFICATIONS[0]!, targetEmail: null, channel: 'in_app' as const };
    expect(NotificationSchema.safeParse(n).success).toBe(true);
  });

  it('rechaza attempts negativos', () => {
    const n = { ...FIXTURE_NOTIFICATIONS[0]!, attempts: -1 };
    expect(NotificationSchema.safeParse(n).success).toBe(false);
  });

  it('rechaza attempts > 32', () => {
    const n = { ...FIXTURE_NOTIFICATIONS[0]!, attempts: 33 };
    expect(NotificationSchema.safeParse(n).success).toBe(false);
  });

  it('rechaza body > 4000 chars', () => {
    const n = { ...FIXTURE_NOTIFICATIONS[0]!, body: 'x'.repeat(4001) };
    expect(NotificationSchema.safeParse(n).success).toBe(false);
  });
});

describe('NotificationTypeSchema', () => {
  it('acepta toda la lista cerrada', () => {
    const allTypes = [
      'waitlist_new', 'waitlist_resolved', 'pedido_confirmed',
      'pedido_pending_aged', 'pedido_cancelled', 'rendicion_approved',
      'rendicion_rejected', 'alta_cliente_approved', 'alta_cliente_rejected',
      'stock_asig_released', 'task_assigned', 'task_due_soon', 'generic',
    ];
    for (const t of allTypes) {
      expect(NotificationTypeSchema.safeParse(t).success).toBe(true);
    }
  });

  it('rechaza type arbitrario (anti inyeccion)', () => {
    expect(NotificationTypeSchema.safeParse('admin_override').success).toBe(false);
    expect(NotificationTypeSchema.safeParse('').success).toBe(false);
    expect(NotificationTypeSchema.safeParse('generic2').success).toBe(false);
  });
});

describe('NotificationChannelSchema', () => {
  it('acepta email/in_app/push', () => {
    for (const c of ['email', 'in_app', 'push'] as const) {
      expect(NotificationChannelSchema.safeParse(c).success).toBe(true);
    }
  });
  it('rechaza sms u otros', () => {
    expect(NotificationChannelSchema.safeParse('sms').success).toBe(false);
  });
});

describe('NotificationStateSchema', () => {
  it('acepta queued/sent/failed/skipped', () => {
    for (const s of ['queued', 'sent', 'failed', 'skipped'] as const) {
      expect(NotificationStateSchema.safeParse(s).success).toBe(true);
    }
  });
  it('rechaza pending/processing', () => {
    expect(NotificationStateSchema.safeParse('pending').success).toBe(false);
    expect(NotificationStateSchema.safeParse('processing').success).toBe(false);
  });
});

describe('NotificationPayloadSchema', () => {
  it('acepta payload con strings/numbers/booleans/nulls', () => {
    const parsed = NotificationPayloadSchema.safeParse({
      waitlistId: 'wl-1',
      orderNumber: 42,
      resolved: true,
      extra: null,
    });
    expect(parsed.success).toBe(true);
  });

  it('rechaza payload con > 32 keys', () => {
    const payload: Record<string, string> = {};
    for (let i = 0; i < 33; i++) payload[`k${i}`] = 'v';
    expect(NotificationPayloadSchema.safeParse(payload).success).toBe(false);
  });

  it('rechaza valores que son objetos anidados', () => {
    const parsed = NotificationPayloadSchema.safeParse({
      nested: { foo: 'bar' } as unknown as string,
    });
    expect(parsed.success).toBe(false);
  });

  it('rechaza string > 1024 chars en valor', () => {
    const parsed = NotificationPayloadSchema.safeParse({
      big: 'x'.repeat(1025),
    });
    expect(parsed.success).toBe(false);
  });
});

describe('NotificationCreateInputSchema', () => {
  it('aplica defaults (channel=email, body=null, payload=null, emails null)', () => {
    const parsed = NotificationCreateInputSchema.safeParse({
      idempotencyKey: 'key-1',
      type: 'generic',
      targetUid: 'uid-target',
      fromUid: 'uid-system',
      title: 'Hola',
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.channel).toBe('email');
      expect(parsed.data.body).toBeNull();
      expect(parsed.data.payload).toBeNull();
      expect(parsed.data.targetEmail).toBeNull();
      expect(parsed.data.fromEmail).toBeNull();
    }
  });

  it('rechaza sin idempotencyKey', () => {
    const parsed = NotificationCreateInputSchema.safeParse({
      type: 'generic',
      targetUid: 'uid-target',
      fromUid: 'uid-system',
      title: 'Hola',
    });
    expect(parsed.success).toBe(false);
  });

  it('rechaza idempotencyKey > 128 chars', () => {
    const parsed = NotificationCreateInputSchema.safeParse({
      idempotencyKey: 'x'.repeat(129),
      type: 'generic',
      targetUid: 'uid-target',
      fromUid: 'uid-system',
      title: 'Hola',
    });
    expect(parsed.success).toBe(false);
  });
});

describe('NotificationListQuerySchema', () => {
  it('coerce + defaults', () => {
    const parsed = NotificationListQuerySchema.safeParse({ limit: '10' });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.limit).toBe(10);
      expect(parsed.data.offset).toBe(0);
    }
  });

  it('filtra por state=queued', () => {
    const parsed = NotificationListQuerySchema.safeParse({ state: 'queued' });
    expect(parsed.success).toBe(true);
  });

  it('rechaza limit > 200', () => {
    expect(NotificationListQuerySchema.safeParse({ limit: 999 }).success).toBe(false);
  });
});

describe('NotificationListResponseSchema', () => {
  it('valida shape', () => {
    const parsed = NotificationListResponseSchema.safeParse({
      data: FIXTURE_NOTIFICATIONS,
      total: FIXTURE_NOTIFICATIONS.length,
      limit: 50,
      offset: 0,
    });
    expect(parsed.success).toBe(true);
  });
});

describe('NotificationSendResponseSchema', () => {
  it('created=true + notification valida', () => {
    const parsed = NotificationSendResponseSchema.safeParse({
      created: true,
      notification: FIXTURE_NOTIFICATIONS[0],
    });
    expect(parsed.success).toBe(true);
  });

  it('created=false (idempotencia hit) + notification existente', () => {
    const parsed = NotificationSendResponseSchema.safeParse({
      created: false,
      notification: FIXTURE_NOTIFICATIONS[1],
    });
    expect(parsed.success).toBe(true);
  });
});

describe('Fixtures notificaciones invariantes', () => {
  it('idempotencyKey es unica entre fixtures', () => {
    const keys = new Set(FIXTURE_NOTIFICATIONS.map((n) => n.idempotencyKey));
    expect(keys.size).toBe(FIXTURE_NOTIFICATIONS.length);
  });

  it('state=sent implica sentAt no-null + attempts >= 1', () => {
    const sent = FIXTURE_NOTIFICATIONS.filter((n) => n.state === 'sent');
    for (const n of sent) {
      expect(n.sentAt).not.toBeNull();
      expect(n.attempts).toBeGreaterThanOrEqual(1);
    }
  });

  it('state=queued implica sentAt null + attempts 0', () => {
    const queued = FIXTURE_NOTIFICATIONS.filter((n) => n.state === 'queued');
    for (const n of queued) {
      expect(n.sentAt).toBeNull();
      expect(n.attempts).toBe(0);
    }
  });

  it('state=skipped implica sentAt null', () => {
    const skipped = FIXTURE_NOTIFICATIONS.filter((n) => n.state === 'skipped');
    for (const n of skipped) {
      expect(n.sentAt).toBeNull();
    }
  });
});
