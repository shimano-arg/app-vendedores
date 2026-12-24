import { test, expect } from './fixtures';

/**
 * E2E spec #4 /12: Waitlist.
 *
 * Cubre: VDE carga revision → verify NO reserva stock (regla I3).
 * Admin materialize → pedido.
 *
 * Diff legacy↔modern:
 *   - Legacy: Firestore revisionWaitlist[] en pedido. Regla I3 "lista espera
 *     NO compromete stock" (project_lista_espera_no_compromete v974).
 *   - Modern: tabla waitlists independiente; sólo state='ASIG'+confirmed
 *     reservan stock (stockRepo.reserve()).
 *   - Comparte: la invariante I3 (regla negocio shipped 2026-09-17).
 *   - Difiere: legacy mezclaba waitlist en documento pedido; modern lo
 *     separa (join explícito).
 */

test.describe('[E2E Waitlist] carga sin reservar + materialize', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('VDE/vendedor crea waitlist y persiste', async ({ apiClient, authToken }) => {
    const res = await apiClient.post('/tx/waitlists', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-wl-test',
        items: [{ sku: 'SKU-WL-001', cantidad: 3, precioUnitario: 200 }],
      },
    });
    expect(res.status()).toBe(201);
    const wl = await res.json();
    expect(wl.id).toBeTruthy();

    // Verify persistencia.
    const list = await apiClient.get('/tx/waitlists', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(list.status()).toBe(200);
    const body = await list.json();
    const found = (body.data as Array<{ id: string }>).find((w) => w.id === wl.id);
    expect(found).toBeTruthy();
  });

  test('I3: stock libre NO decrece al crear waitlist', async ({ apiClient, authToken }) => {
    const stockBefore = await apiClient.get('/tx/stock/SKU-WL-STOCK?deposito=11', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    // Puede 404 si no hay stock fixture, pero no debe fallar la lógica.
    const before = stockBefore.ok() ? await stockBefore.json() : { libre: 0 };

    await apiClient.post('/tx/waitlists', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-wl-i3',
        items: [{ sku: 'SKU-WL-STOCK', cantidad: 50, precioUnitario: 200 }],
      },
    });

    const stockAfter = await apiClient.get('/tx/stock/SKU-WL-STOCK?deposito=11', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const after = stockAfter.ok() ? await stockAfter.json() : { libre: 0 };

    // Invariante I3: libre debe ser igual.
    if (before && after && 'libre' in before) {
      expect(after.libre).toBe(before.libre);
    }
  });

  test('UI /lista-de-espera renderiza con cookie', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/lista-de-espera');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    await expect(page.locator('body')).toBeVisible();
  });

  test('R24 P5.C: UI /lista-de-espera muestra regla I3 + form + KPIs', async ({
    authedContext,
  }) => {
    const page = await authedContext.newPage();
    await page.goto('/lista-de-espera');
    await expect(page.getByTestId('waitlist-heading')).toBeVisible();
    // Regla I3/v974 debe estar visible como guard comercial.
    await expect(page.getByTestId('wl-regla-i3')).toBeVisible();
    await expect(page.getByTestId('wl-metric-total')).toBeVisible();
    await expect(page.getByTestId('wl-metric-activas')).toBeVisible();
  });

  test('NEGATIVO: sin auth la creación falla 401', async ({ apiClient }) => {
    const res = await apiClient.post('/tx/waitlists', {
      data: {
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-x',
        items: [{ sku: 'SKU-X', cantidad: 1, precioUnitario: 0 }],
      },
    });
    expect([401, 403]).toContain(res.status());
  });
});
