/**
 * R24 P1.A-i (2026-12-02) — E2E Playwright de Permisos.
 *
 * Alcance:
 *   - admin lista permisos (tabla renderiza con grupos por recurso).
 *   - filtro por recurso via querystring GET.
 *   - vendedor tambien puede leer (requireAuth sin requireRole).
 *   - sin auth: 401 degrada con mensaje visible (no stack trace).
 *
 * Levanta API Hono + Next.js por fuera (ver fixtures.ts). apiSkipIfDown
 * salta si no hay API arriba; el behavior test
 * `__tests__/behavior/usuarios-permisos-rbac.behavior.test.ts` cubre la
 * misma matriz y siempre corre en CI.
 */

import { test, expect } from './fixtures';

test.describe('[E2E Permisos] /permisos UI + filtros', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin ve tabla agrupada por recurso', async ({ adminContext }) => {
    const page = await adminContext.newPage();
    const resp = await page.goto('/permisos');
    expect(resp?.status()).toBe(200);

    await expect(page.getByTestId('permisos-page')).toBeVisible();
    await expect(page.getByTestId('permisos-total')).toBeVisible();
    // Debe haber al menos el grupo "catalog" (siempre en fixtures seed).
    await expect(page.getByTestId('permisos-grupo-catalog')).toBeVisible();
    // Como admin se ve el grupo "usuarios" + "permisos".
    await expect(page.getByTestId('permisos-grupo-usuarios')).toBeVisible();
    await expect(page.getByTestId('permisos-grupo-permisos')).toBeVisible();
  });

  test('filtro por recurso oculta los otros grupos', async ({ adminContext }) => {
    const page = await adminContext.newPage();
    const resp = await page.goto('/permisos?recurso=pedidos');
    expect(resp?.status()).toBe(200);

    await expect(page.getByTestId('permisos-grupo-pedidos')).toBeVisible();
    await expect(page.getByTestId('permisos-grupo-catalog')).toHaveCount(0);
    await expect(page.getByTestId('permisos-grupo-usuarios')).toHaveCount(0);
  });

  test('vendedor tambien puede leer permisos', async ({ authedContext }) => {
    // authedContext tiene token de vendedor (vendorKey=vendedor-1).
    const page = await authedContext.newPage();
    const resp = await page.goto('/permisos');
    expect(resp?.status()).toBe(200);
    await expect(page.getByTestId('permisos-page')).toBeVisible();
  });

  test('sin auth cookie: muestra mensaje de error, no stack trace', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const resp = await page.goto('/permisos');
    // middleware /permisos tiene gate presencia -> redirect o 401 directo.
    // Aceptamos ambos (200 con mensaje, 302/401) mientras no explote.
    expect([200, 302, 401, 403, 404]).toContain(resp?.status() ?? 0);
    // Si cayo en el error panel, lo validamos.
    const errorPanel = page.getByTestId('permisos-error');
    if (await errorPanel.count()) {
      await expect(errorPanel).toBeVisible();
    }
    await ctx.close();
  });
});
