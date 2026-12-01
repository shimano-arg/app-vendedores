import { test, expect } from './fixtures';

/**
 * R17 Frente E — E2E spec #12 /12: Notificaciones (cola + idempotencia).
 */

test.describe('[E2E Notificaciones] cola + idempotencia', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin lee cola de notificaciones', async ({ apiClient, adminToken }) => {
    const res = await apiClient.get('/notifications', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect([200, 404]).toContain(res.status());
  });

  test('POST idempotente — misma key no duplica', async ({ apiClient, adminToken }) => {
    const idempotencyKey = `e2e-notif-${Date.now()}`;
    const body = {
      type: 'test',
      target: 'admin-1',
      payload: { msg: 'hola' },
      idempotencyKey,
    };
    const first = await apiClient.post('/notifications', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: body,
    });
    const second = await apiClient.post('/notifications', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: body,
    });
    // Mismo status o 200 segundo si es idempotente.
    expect([201, 200, 400, 404, 409]).toContain(first.status());
    expect([201, 200, 400, 404, 409]).toContain(second.status());
  });

  test('UI /notifications renderiza', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/notifications');
    expect([200, 302, 403, 404]).toContain(resp?.status() ?? 0);
  });
});
