import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { mintToken, bearer } from './_helpers/jwt';

/**
 * Tests end-to-end (API level) para R15 §9 Bloque C modulo 7.
 *
 * Cubre:
 *   - Auth: 401 sin token.
 *   - Target scope: 403 vendor consulta targetUid ajeno.
 *   - POST /notifications/send admin-only.
 *   - Idempotency: dos POSTs con misma key => 200 + created=false.
 *   - from_uid se sobreescribe con auth.userId (anti spoof).
 */

describe('GET /notifications auth', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/notifications');
    expect(res.status).toBe(401);
  });

  it('200 admin ve todas', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin-1', role: 'admin', vendorKey: null });
    const res = await app.request('/notifications', { headers: bearer(token) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: unknown[]; total: number };
    expect(Array.isArray(json.data)).toBe(true);
  });

  it('200 reader ve todas', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'r-1', role: 'reader', vendorKey: null });
    const res = await app.request('/notifications', { headers: bearer(token) });
    expect(res.status).toBe(200);
  });

  it('403 vendedor filtra targetUid de otro user', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-1', role: 'vendedor', vendorKey: 'v-1' });
    const res = await app.request('/notifications?targetUid=uid-user-vendedor-2', {
      headers: bearer(token),
    });
    expect(res.status).toBe(403);
  });

  it('200 vendedor sin targetUid filtra automaticamente al userId propio', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'uid-user-vendedor-1', role: 'vendedor', vendorKey: 'v-1' });
    const res = await app.request('/notifications', { headers: bearer(token) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Array<{ targetUid: string }> };
    for (const n of json.data) expect(n.targetUid).toBe('uid-user-vendedor-1');
  });
});

/**
 * R24 P9 — Tests de GET /notifications/:id usan notifs creadas ad-hoc
 * (FIXTURE_NOTIFICATIONS seed removido). Cada test crea su propia notif
 * via POST /notifications/send y luego la consulta por id.
 */
describe('GET /notifications/:id', () => {
  async function createAs(
    app: ReturnType<typeof buildApp>,
    targetUid: string,
    idempotencyKey: string,
  ): Promise<string> {
    const adminToken = mintToken({ sub: 'admin', role: 'admin', vendorKey: null });
    const res = await app.request('/notifications/send', {
      method: 'POST',
      headers: { ...bearer(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey,
        type: 'generic',
        targetUid,
        fromUid: 'ignored',
        title: `Seed ${idempotencyKey}`,
      }),
    });
    const json = (await res.json()) as { notification: { id: string } };
    return json.notification.id;
  }

  it('200 admin obtiene notif que acaba de crear', async () => {
    const app = buildApp();
    const id = await createAs(
      app,
      'uid-user-vendedor-1',
      'get-id-admin-' + Math.random(),
    );
    const token = mintToken({ sub: 'admin', role: 'admin', vendorKey: null });
    const res = await app.request(`/notifications/${id}`, { headers: bearer(token) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { id: string };
    expect(json.id).toBe(id);
  });

  it('404 notificacion inexistente', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin', role: 'admin', vendorKey: null });
    const res = await app.request('/notifications/notif-xxx-ghost', {
      headers: bearer(token),
    });
    expect(res.status).toBe(404);
  });

  it('403 vendedor consulta notif ajena (target scope mismatch)', async () => {
    const app = buildApp();
    const id = await createAs(
      app,
      'uid-user-vendedor-1',
      'get-id-ajeno-' + Math.random(),
    );
    const token = mintToken({ sub: 'otro-uid', role: 'vendedor', vendorKey: 'v-1' });
    const res = await app.request(`/notifications/${id}`, { headers: bearer(token) });
    expect(res.status).toBe(403);
  });

  it('200 vendedor consulta notif propia', async () => {
    const app = buildApp();
    const targetUid = 'uid-user-vendedor-1';
    const id = await createAs(app, targetUid, 'get-id-propia-' + Math.random());
    const token = mintToken({ sub: targetUid, role: 'vendedor', vendorKey: 'v-1' });
    const res = await app.request(`/notifications/${id}`, { headers: bearer(token) });
    expect(res.status).toBe(200);
  });
});

describe('POST /notifications/send', () => {
  it('401 sin token', async () => {
    const app = buildApp();
    const res = await app.request('/notifications/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'x',
        type: 'generic',
        targetUid: 't',
        fromUid: 's',
        title: 'T',
      }),
    });
    expect(res.status).toBe(401);
  });

  it('403 vendedor no puede enviar (admin-only)', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'u-1', role: 'vendedor', vendorKey: 'v-1' });
    const res = await app.request('/notifications/send', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'test:send-' + Math.random(),
        type: 'generic',
        targetUid: 'uid-target',
        fromUid: 'u-1',
        title: 'Test',
      }),
    });
    expect(res.status).toBe(403);
  });

  it('403 reader no puede enviar', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'r', role: 'reader', vendorKey: null });
    const res = await app.request('/notifications/send', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'x',
        type: 'generic',
        targetUid: 't',
        fromUid: 's',
        title: 'T',
      }),
    });
    expect(res.status).toBe(403);
  });

  it('201 admin encola notificacion nueva', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin', role: 'admin', vendorKey: null });
    const key = 'test:route-send-' + Math.random();
    const res = await app.request('/notifications/send', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: key,
        type: 'generic',
        targetUid: 'uid-target-xyz',
        fromUid: 'ignored-fake',
        title: 'Hello',
      }),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as {
      created: boolean;
      notification: { fromUid: string; state: string };
    };
    expect(json.created).toBe(true);
    expect(json.notification.state).toBe('queued');
    // fromUid se forzo al auth real (anti spoof).
    expect(json.notification.fromUid).toBe('admin');
  });

  it('200 idempotency hit: 2do POST con misma key devuelve created=false', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin', role: 'admin', vendorKey: null });
    const key = 'test:route-idempotent-' + Math.random();
    const payload = {
      idempotencyKey: key,
      type: 'generic' as const,
      targetUid: 'uid-target-dedupe',
      fromUid: 'admin',
      title: 'Primera',
    };
    const first = await app.request('/notifications/send', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(first.status).toBe(201);

    const second = await app.request('/notifications/send', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, title: 'Segunda ignorada' }),
    });
    expect(second.status).toBe(200);
    const json = (await second.json()) as {
      created: boolean;
      notification: { title: string };
    };
    expect(json.created).toBe(false);
    expect(json.notification.title).toBe('Primera');
  });

  it('400 type invalido (anti inyeccion)', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin', role: 'admin', vendorKey: null });
    const res = await app.request('/notifications/send', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'x',
        type: 'admin_override',
        targetUid: 't',
        fromUid: 's',
        title: 'T',
      }),
    });
    expect(res.status).toBe(400);
  });

  it('400 title vacio', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin', role: 'admin', vendorKey: null });
    const res = await app.request('/notifications/send', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'x',
        type: 'generic',
        targetUid: 't',
        fromUid: 's',
        title: '',
      }),
    });
    expect(res.status).toBe(400);
  });

  it('400 idempotencyKey > 128', async () => {
    const app = buildApp();
    const token = mintToken({ sub: 'admin', role: 'admin', vendorKey: null });
    const res = await app.request('/notifications/send', {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'x'.repeat(129),
        type: 'generic',
        targetUid: 't',
        fromUid: 's',
        title: 'T',
      }),
    });
    expect(res.status).toBe(400);
  });
});
