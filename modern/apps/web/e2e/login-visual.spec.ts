/**
 * R24 P5.E — E2E visual login legacy.
 *
 * Valida que /login rendea:
 *   - overlay full-screen con background.
 *   - card centrada con logo Shimano.
 *   - form email+password+submit visible sin auth.
 *   - link a politica de privacidad.
 *
 * El flujo de signIn/session ya esta cubierto en smoke-20-modulos.spec.ts.
 * Este spec solo valida la UI estatica.
 */

import { test, expect } from './fixtures';

test.describe('[E2E R24 P5.E] /login visual', () => {
  test('rendea card con logo, form y privacy link', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const resp = await page.goto('/login');
    expect(resp?.status()).toBe(200);
    await expect(page.getByTestId('login-overlay')).toBeVisible();
    await expect(page.getByTestId('login-section')).toBeVisible();
    await expect(page.getByTestId('login-logo')).toBeVisible();
    await expect(page.getByTestId('login-form')).toBeVisible();
    await expect(page.getByTestId('login-email')).toBeVisible();
    await expect(page.getByTestId('login-password')).toBeVisible();
    await expect(page.getByTestId('login-submit')).toBeVisible();
    await expect(page.getByTestId('login-privacy')).toBeVisible();
    await ctx.close();
  });

  test('next param se refleja en la UI', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/login?next=/pedidos');
    await expect(page.getByTestId('login-next')).toHaveText('/pedidos');
    await ctx.close();
  });
});
