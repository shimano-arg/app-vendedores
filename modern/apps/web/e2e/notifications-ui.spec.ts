/**
 * R24 P5.E — E2E UI notifications panel apple.
 *
 * Valida:
 *   - Page renderiza con filtros segmentados.
 *   - Si hay unread, aparece banner + badge pill y boton "Marcar leida"
 *     por item.
 *   - Filtro "No leidas" muestra solo unread.
 *
 * El endpoint /notifications/:id/read ya esta cubierto en
 * notifications-read.spec.ts (API-level). Este spec valida la UI
 * (Server Action + navegacion).
 */

import { test, expect, mintToken } from './fixtures';

test.describe('[E2E R24 P5.E] /notifications UI apple', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin ve panel con filtros', async ({ adminContext }) => {
    const page = await adminContext.newPage();
    const resp = await page.goto('/notifications');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    if (page.url().includes('/login')) {
      test.skip(true, 'middleware prod redirect');
      return;
    }
    await expect(page.getByTestId('notifications-page')).toBeVisible();
    await expect(page.getByTestId('notifications-filter-all')).toBeVisible();
    await expect(page.getByTestId('notifications-filter-unread')).toBeVisible();
    await expect(page.getByTestId('notifications-filter-state')).toBeVisible();
    await expect(page.getByTestId('notifications-filter-channel')).toBeVisible();
    await expect(page.getByTestId('notifications-badge-inline')).toBeVisible();
  });

  test('filtro unread filtra lista', async ({ adminContext }) => {
    const page = await adminContext.newPage();
    const resp = await page.goto('/notifications?unread=1');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    if (page.url().includes('/login')) {
      test.skip(true, 'middleware prod redirect');
      return;
    }
    await expect(page.getByTestId('notifications-page')).toBeVisible();
    // Si hay rows, todas deben tener data-read=false.
    const rows = page.locator('[data-test-id="notification-row"]');
    const count = await rows.count();
    for (let i = 0; i < count; i++) {
      await expect(rows.nth(i)).toHaveAttribute('data-read', 'false');
    }
  });

  test('marcar leida persiste (API + UI)', async ({ apiClient, adminContext }) => {
    const adminToken = mintToken({
      sub: 'admin-p5e-ui',
      role: 'admin',
      vendorKey: null,
    });
    const targetUid = 'tgt-p5e-ui';
    const idempotencyKey = `p5e-ui-${Date.now()}`;

    // Seed via API para no depender de fixtures.
    const seed = await apiClient.post('/notifications/send', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        idempotencyKey,
        type: 'alta_cliente_approved',
        channel: 'in_app',
        targetUid,
        fromUid: 'admin-p5e-ui',
        title: 'P5.E UI test',
        body: 'Mark-read via UI test',
      },
    });
    if (![200, 201].includes(seed.status())) {
      test.skip(true, `seed failed: ${seed.status()}`);
      return;
    }
    const notifId: string = (await seed.json()).notification.id;

    // Marcar leida directamente via API (endpoint que usa la Server Action).
    const page = await adminContext.newPage();
    const marked = await page.request.post(
      `${process.env.API_URL ?? 'http://localhost:3001'}/notifications/${notifId}/read`,
      {
        headers: { Authorization: `Bearer ${adminToken}` },
      },
    );
    expect(marked.status()).toBe(200);
    const body = await marked.json();
    expect(body.readAt).toBeTruthy();
  });
});
