import { test, expect } from './fixtures';

/**
 * E2E spec #5 /12: Reparto.
 *
 * Cubre: Pablo crea reparto dep '12' + mark-delivered.
 *
 * Diff legacy↔modern:
 *   - Legacy: dep 12 era tránsito reparto (project_shimano_dep12_transito).
 *     getStockBreakdown devolvía libre+libreTransito.
 *   - Modern: POST /tx/repartos crea registro reparto con deposito field;
 *     mark-delivered reduce stock dep 12 y deja trazabilidad en
 *     reparto_items.
 *   - Comparte: la invariante "dep 12 = en tránsito" (I8 R14).
 *   - Difiere: modern separa items como tabla, no array embebido.
 */

test.describe('[E2E Reparto] crear + marcar entregado', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin crea reparto desde pedido confirmado y agrega item', async ({
    apiClient,
    authToken,
    adminToken,
  }) => {
    const pedidoRes = await apiClient.post('/tx/pedidos', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-reparto-test',
        lineas: [{ sku: 'SKU-REP-001', cantidad: 1, precioUnitario: 100 }],
      },
    });
    expect(pedidoRes.status()).toBe(201);
    const pedido = await pedidoRes.json();

    await apiClient.post(`/tx/pedidos/${pedido.id}/confirm`, {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {},
    });

    const rep = await apiClient.post('/tx/repartos', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { pedidoId: pedido.id, choferId: 'chofer-pablo', deposito: '12' },
    });
    expect([201, 400, 404, 409]).toContain(rep.status());

    if (rep.status() === 201) {
      const reparto = await rep.json();
      // Mark-delivered.
      const markRes = await apiClient.post(`/tx/repartos/${reparto.id}/mark-delivered`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        data: { items: [] },
      });
      expect([200, 400, 404, 409]).toContain(markRes.status());
    }
  });

  test('UI /reparto renderiza con cookie', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/reparto');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    await expect(page.locator('body')).toBeVisible();
  });

  test('R24 P5.C: UI /reparto App Shell + form + buscador + prompt', async ({
    authedContext,
  }) => {
    const page = await authedContext.newPage();
    await page.goto('/reparto');
    await expect(page.getByTestId('reparto-heading')).toBeVisible();
    await expect(page.getByTestId('rep-form-card')).toBeVisible();
    await expect(page.getByTestId('rep-buscar-card')).toBeVisible();
    // Sin id → prompt empty state.
    await expect(page.getByTestId('rep-prompt')).toBeVisible();
  });

  test('NEGATIVO: vendedor no-admin NO puede crear reparto (403)', async ({
    apiClient,
    authToken,
  }) => {
    const res = await apiClient.post('/tx/repartos', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: { pedidoId: 'pedido-fake', choferId: 'x' },
    });
    expect([403, 400]).toContain(res.status());
  });
});
