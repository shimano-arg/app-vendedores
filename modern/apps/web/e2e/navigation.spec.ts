/**
 * R14 §7 — Playwright ampliado: navegacion cross-page modern/.
 *
 * Diferencia vs smoke.spec.ts:
 *   - smoke valida landing + list de 3 vendedores demo (SSR hardcoded).
 *   - navigation valida que las rutas /productos y /clientes renderizan
 *     con la API Hono real detras (service Postgres poblado con seeds).
 *
 * Pre-condicion (lo exige el job `playwright-full`):
 *   - PG16 service + migraciones aplicadas.
 *   - API Hono corriendo en :8787 (apps/api start).
 *   - Next.js corriendo en :3000 (apps/web start).
 */

import { test, expect } from '@playwright/test';

// R18 Frente A: tests pre-existentes nacieron antes del middleware auth
// de R17 Frente E. Establecer cookie sv_token=stub antes de cada test para
// pasar el gate presencia. El middleware no valida firma (defense-in-depth
// real sigue siendo server-side).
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

test.describe('R14 §7 — navegacion cross-page', () => {
  // Scope a `<main>` para distinguir del `<nav>` que repite los mismos nombres.
  // La nav global tiene {"Inicio", "Catalogo (auth)", "Productos (legacy)",
  // "Clientes", "Vendedores"}; la landing body tiene {"Catalogo", "Clientes",
  // "Vendedores"}. Playwright strict-mode rechaza el locator ambiguo.
  test('landing -> link a /productos navega y muestra h1', async ({ page }) => {
    await page.goto('/');
    await page
      .getByRole('main')
      .getByRole('link', { name: /^Catalogo/i })
      .click();
    await expect(page).toHaveURL(/\/productos/);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
  });

  test('landing -> link a /clientes navega y muestra h1', async ({ page }) => {
    await page.goto('/');
    await page
      .getByRole('main')
      .getByRole('link', { name: /^Clientes$/ })
      .click();
    await expect(page).toHaveURL(/\/clientes/);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
  });

  test('landing -> link a /vendedor navega al listado', async ({ page }) => {
    await page.goto('/');
    await page
      .getByRole('main')
      .getByRole('link', { name: /^Vendedores$/ })
      .click();
    await expect(page).toHaveURL(/\/vendedor/);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
  });
});

test.describe('R14 §7 — detalle con API (requiere PG seed)', () => {
  test('click en vendedor-1 muestra detalle con email', async ({ page }) => {
    // Este es el test #3 que smoke.spec.ts excluia (requiere API+DB).
    // Con PG+API arriba, el Server Component renderiza datos reales.
    await page.goto('/');
    await page.getByRole('link', { name: /Vendedor 1/ }).click();
    await expect(page).toHaveURL(/\/vendedor\/vendedor-1$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      'Vendedor 1 (demo)',
    );
    await expect(page.getByText('vendedor1@example.test')).toBeVisible();
  });
});

test.describe('R14 §7 — resiliencia frente a API caida (contrato degradado)', () => {
  test('/productos sin API responde sin romper el render', async ({
    page,
  }) => {
    // Interceptamos fetches a /productos de la API y los fallamos.
    // Debe rendirar el h1 + un mensaje de error estructurado, no un stack trace.
    await page.route('**/productos**', (route) => {
      // Solo interceptamos cuando es el call al API (:8787), no la navegacion
      // al Next.js :3000. El request URL contiene host:port.
      const url = route.request().url();
      if (url.includes(':8787')) {
        return route.abort('failed');
      }
      return route.continue();
    });
    await page.goto('/productos');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // La pagina debe seguir rindiendo, no crashear.
  });
});
