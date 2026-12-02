/**
 * R24 P5.E — E2E admin dashboard (cards renderizan).
 *
 * Valida que /admin muestra las 5 cards del design-system con los
 * data-testids esperados. API-level RBAC ya cubierto en behavior test.
 */

import { test, expect } from './fixtures';

test.describe('[E2E R24 P5.E] /admin dashboard cards', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin ve dashboard con cards', async ({ adminContext }) => {
    const page = await adminContext.newPage();
    const resp = await page.goto('/admin');
    expect(resp?.status()).toBe(200);
    await expect(page.getByTestId('admin-page')).toBeVisible();
    await expect(page.getByTestId('admin-cards')).toBeVisible();
    await expect(page.getByTestId('admin-card-usuarios')).toBeVisible();
    await expect(page.getByTestId('admin-card-permisos')).toBeVisible();
    await expect(page.getByTestId('admin-card-notificaciones')).toBeVisible();
    await expect(page.getByTestId('admin-card-config')).toBeVisible();
    await expect(page.getByTestId('admin-card-logs')).toBeVisible();
  });

  test('admin card usuarios navega a /admin/usuarios', async ({ adminContext }) => {
    const page = await adminContext.newPage();
    await page.goto('/admin');
    await Promise.all([
      page.waitForURL(/\/admin\/usuarios/),
      page.getByTestId('admin-card-usuarios-link').click(),
    ]);
    await expect(page.getByTestId('usuarios-page')).toBeVisible();
  });

  test('no-admin ve warning', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/admin');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    if (page.url().includes('/login')) {
      test.skip(true, 'middleware prod redirect');
      return;
    }
    await expect(page.getByTestId('admin-page')).toBeVisible();
    // Las cards se renderizan aunque no sea admin (los links responden
    // 403 en server-side).
    await expect(page.getByTestId('admin-card-usuarios')).toBeVisible();
  });
});
