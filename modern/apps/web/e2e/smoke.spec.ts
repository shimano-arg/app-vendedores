import { test, expect } from '@playwright/test';

// R18 Frente A: middleware R17 Frente E protege /vendedor/*. Set cookie stub
// para pasar el gate de presencia (defense-in-depth server-side intacto).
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

test('landing muestra h1 "App Vendedores Shimano"', async ({ page }) => {
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: /App Vendedores Shimano/i, level: 1 }),
  ).toBeVisible();
});

test('landing lista 3 vendedores demo con links', async ({ page }) => {
  await page.goto('/');
  const links = page.getByRole('link', { name: /Vendedor [123]/ });
  await expect(links).toHaveCount(3);
});

test('click en vendedor-1 navega a /vendedor/vendedor-1 y muestra datos', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: /Vendedor 1/ }).click();
  await expect(page).toHaveURL(/\/vendedor\/vendedor-1$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'Vendedor 1 (demo)',
  );
  await expect(page.getByText('vendedor1@example.test')).toBeVisible();
});
