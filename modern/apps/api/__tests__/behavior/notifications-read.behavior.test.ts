import { describe, it, expect, beforeEach } from 'vitest';
import { buildApp } from '../../src/app.js';
import { mintToken, bearer } from '../_helpers/jwt.js';

/**
 * R20 Frente C §11 — Mark notification as read (behavior test).
 *
 * Reglas:
 *   - POST /notifications/:id/read:
 *     - 200 cuando target marca su propia.
 *     - 200 idempotente al re-marcar.
 *     - 404 cuando no es tuya (cross-scope).
 *     - 401 sin auth.
 *   - NO 400/409 como exito (R20 §11).
 */

const adminToken = mintToken({ role: 'admin', vendorKey: null, sub: 'admin-nr' });
const targetToken = mintToken({
  role: 'vendedor',
  vendorKey: 'vendedor-1',
  sub: 'tgt-nr',
});
const otroToken = mintToken({
  role: 'vendedor',
  vendorKey: 'vendedor-2',
  sub: 'otro-nr',
});

describe('R20 §11 — POST /notifications/:id/read', () => {
  let app: ReturnType<typeof buildApp>;

  beforeEach(() => {
    app = buildApp();
  });

  it('401 sin auth', async () => {
    const res = await app.request('/notifications/notif-anything/read', {
      method: 'POST',
    });
    expect(res.status).toBe(401);
  });

  it('404 cuando el id no existe', async () => {
    const res = await app.request('/notifications/notif-nonexistent/read', {
      method: 'POST',
      headers: { ...bearer(targetToken) },
    });
    expect(res.status).toBe(404);
  });

  it('200 cuando target marca su propia notificacion', async () => {
    // Seed via POST /notifications/send (admin).
    const seed = await app.request('/notifications/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify({
        idempotencyKey: `nr-${Date.now()}`,
        type: 'alta_cliente_approved',
        channel: 'in_app',
        targetUid: 'tgt-nr',
        fromUid: 'ignored-admin',
        title: 'R20 test',
        body: 'body',
      }),
    });
    expect([200, 201]).toContain(seed.status);
    const seedBody = (await seed.json()) as { notification: { id: string } };
    const id = seedBody.notification.id;

    const marked = await app.request(`/notifications/${id}/read`, {
      method: 'POST',
      headers: { ...bearer(targetToken) },
    });
    expect(marked.status).toBe(200);
    const body = (await marked.json()) as { readAt: string | null };
    expect(body.readAt).toBeTruthy();
  });

  it('idempotente: re-marcar no cambia readAt', async () => {
    const seed = await app.request('/notifications/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify({
        idempotencyKey: `nr-idem-${Date.now()}`,
        type: 'alta_cliente_approved',
        channel: 'in_app',
        targetUid: 'tgt-nr',
        fromUid: 'ignored-admin',
        title: 'R20 idem',
        body: null,
      }),
    });
    const id = ((await seed.json()) as { notification: { id: string } }).notification.id;

    const first = await app.request(`/notifications/${id}/read`, {
      method: 'POST',
      headers: { ...bearer(targetToken) },
    });
    const firstReadAt = ((await first.json()) as { readAt: string }).readAt;

    const second = await app.request(`/notifications/${id}/read`, {
      method: 'POST',
      headers: { ...bearer(targetToken) },
    });
    expect(second.status).toBe(200);
    const secondReadAt = ((await second.json()) as { readAt: string }).readAt;
    expect(secondReadAt).toBe(firstReadAt);
  });

  it('cross-scope: otro vendedor NO puede marcar notif ajena (404)', async () => {
    const seed = await app.request('/notifications/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify({
        idempotencyKey: `nr-xscope-${Date.now()}`,
        type: 'alta_cliente_approved',
        channel: 'in_app',
        targetUid: 'tgt-nr',
        fromUid: 'ignored-admin',
        title: 'R20 xscope',
        body: null,
      }),
    });
    const id = ((await seed.json()) as { notification: { id: string } }).notification.id;

    const forbidden = await app.request(`/notifications/${id}/read`, {
      method: 'POST',
      headers: { ...bearer(otroToken) },
    });
    // La API devuelve 404 para no revelar existencia a actores no autorizados.
    expect(forbidden.status).toBe(404);
  });
});
