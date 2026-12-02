import { test, expect } from '@playwright/test';

/**
 * R24 P1.A-ii — Spec E2E Catalog redirect.
 *
 * Valida la dedup /catalog -> /productos declarada en `next.config.mjs`
 * (R18 §11, permanent: true => 308).
 *
 * Invariantes:
 *   - Response 308 recibido cuando el browser solicita /catalog?q=foo.
 *   - URL final termina en /productos?q=foo (querystring preservada).
 *   - Mismo comportamiento para /catalog/:sku -> /productos/:sku.
 */

// Cookie stub R18: el middleware R17 Frente E chequea presencia de sv_token
// en rutas protegidas. /productos no lo requiere en el scaffold actual,
// pero lo seteamos por paridad con otros specs.
test.beforeEach(async ({ context }) => {
  await context.addCookies([
    {
      name: 'sv_token',
      value: 'e2e-playwright-stub',
      domain: 'localhost',
      path: '/',
      httpOnly: false,
      secure: false,
      sameSite: 'Lax',
    },
  ]);
});

test.describe('[R24 E2E Catalog redirect] 308 permanent + querystring preservada', () => {
  test('/catalog?q=foo -> 308 -> /productos?q=foo', async ({ page }) => {
    // Interceptamos la respuesta ANTES de navegar para capturar el 308.
    const waitRedirect = page.waitForResponse(
      (res) => res.url().includes('/catalog') && [301, 308].includes(res.status()),
    );

    await page.goto('/catalog?q=foo');
    const redirectResp = await waitRedirect;

    expect(redirectResp.status()).toBe(308);
    expect(page.url()).toMatch(/\/productos\?q=foo$/);
  });

  test('/catalog/MLA-DEMO -> 308 -> /productos/MLA-DEMO', async ({ page }) => {
    const waitRedirect = page.waitForResponse(
      (res) => res.url().includes('/catalog/') && [301, 308].includes(res.status()),
    );

    await page.goto('/catalog/MLA-DEMO');
    const redirectResp = await waitRedirect;

    expect(redirectResp.status()).toBe(308);
    expect(page.url()).toMatch(/\/productos\/MLA-DEMO$/);
  });
});
