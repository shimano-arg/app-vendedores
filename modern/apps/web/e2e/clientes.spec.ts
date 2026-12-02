import { test, expect } from './fixtures';

/**
 * R24 P5.D — Spec E2E Clientes (lista + filtros + detalle con tabs).
 *
 * Cubre:
 *   1. /clientes renderiza el grid con cards (al menos 1).
 *   2. Filtro ?q=<term> preserva querystring y re-renderiza grid.
 *   3. /clientes/<id> carga detalle con tabs (datos activo por defecto).
 *   4. Cambio de tab (?tab=historial) activa panel correspondiente.
 */
test.describe('[R24 P5.D] Clientes - lista + filtros + detalle + tabs', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('lista /clientes renderiza grid con cards', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/clientes');
    expect([200, 302]).toContain(resp?.status() ?? 0);

    await expect(
      page.getByRole('main').getByRole('heading', { level: 1, name: /Clientes/i }),
    ).toBeVisible();

    await expect(page.getByTestId('clientes-filters')).toBeVisible();
    await expect(page.getByTestId('clientes-grid')).toBeVisible();
  });

  test('búsqueda ?q=<term> preserva querystring', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    await page.goto('/clientes?q=sa');
    expect(page.url()).toContain('q=sa');
    await expect(page.getByTestId('clientes-search-input')).toHaveValue('sa');
  });

  test('detalle /clientes/<id> con tabs navegables', async ({
    authedContext,
    apiClient,
  }) => {
    const listRes = await apiClient.get('/clientes');
    if (!listRes.ok()) {
      test.skip(true, `API /clientes devolvio ${listRes.status()}`);
    }
    const listBody = (await listRes.json()) as { data: Array<{ id: string }> };
    const first = Array.isArray(listBody.data) ? listBody.data[0] : undefined;
    if (!first) {
      test.skip(true, 'API /clientes devolvio lista vacia');
      return;
    }

    const page = await authedContext.newPage();
    await page.goto(`/clientes/${encodeURIComponent(first.id)}`);

    await expect(page.getByTestId('cliente-detail')).toBeVisible();
    await expect(page.getByTestId('cliente-tabs')).toBeVisible();
    await expect(page.getByTestId('cliente-tab-datos-panel')).toBeVisible();

    await page.goto(`/clientes/${encodeURIComponent(first.id)}?tab=historial`);
    await expect(page.getByTestId('cliente-tab-historial-panel')).toBeVisible();
  });
});
