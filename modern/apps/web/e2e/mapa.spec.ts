import { test, expect } from './fixtures';

/**
 * R24 P5.D — Spec E2E Mapa Argentina.
 *
 * Cubre:
 *   1. /mapa renderiza el container + filtros.
 *   2. Leaflet se inicializa (eventualmente desaparece "cargando mapa").
 *   3. Marker count visible.
 *   4. Filtro ?vendedor=<id> preserva querystring.
 *   5. Side drawer con lista de clientes visible.
 */
test.describe('[R24 P5.D] Mapa Argentina - Leaflet + geo.json', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('/mapa renderiza container, filtros y side drawer', async ({
    authedContext,
  }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/mapa');
    expect([200, 302]).toContain(resp?.status() ?? 0);

    await expect(
      page.getByRole('main').getByRole('heading', { level: 1, name: /Mapa Argentina/i }),
    ).toBeVisible();

    await expect(page.getByTestId('mapa-container')).toBeVisible();
    await expect(page.getByTestId('mapa-filters')).toBeVisible();
    await expect(page.getByTestId('mapa-side-drawer')).toBeVisible();
    await expect(page.getByTestId('mapa-legend')).toBeVisible();
  });

  test('Leaflet inicializa y muestra marker count', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    await page.goto('/mapa');
    // Timeout generoso: geo.json pesa ~1MB y la inicializacion de Leaflet
    // depende del tamaño de clientes.
    await expect(page.getByTestId('mapa-marker-count')).toBeVisible({
      timeout: 15_000,
    });
    // El loader debe haber desaparecido.
    await expect(page.getByTestId('mapa-loading')).not.toBeVisible();
  });

  test('filtro ?vendedor= preserva querystring', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    await page.goto('/mapa?vendedor=vendedor-1');
    expect(page.url()).toContain('vendedor=vendedor-1');
    const select = page.getByTestId('mapa-vendedor-filter');
    await expect(select).toHaveValue('vendedor-1');
  });

  test('filtro ?provincia= preserva querystring', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    await page.goto('/mapa?provincia=Buenos%20Aires');
    expect(page.url()).toContain('provincia=');
    const select = page.getByTestId('mapa-provincia-filter');
    await expect(select).toHaveValue('Buenos Aires');
  });
});
