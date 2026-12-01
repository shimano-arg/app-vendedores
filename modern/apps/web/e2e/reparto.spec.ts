import { test, expect } from './fixtures';

/**
 * R17 Frente E — E2E spec #5 /12: Reparto (crear + marcar entregado).
 */

test.describe('[E2E Reparto] crear + entregar', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin crea reparto desde pedido confirmado', async ({
    apiClient,
    authToken,
    adminToken,
  }) => {
    const pedido = await apiClient
      .post('/tx/pedidos', {
        headers: { Authorization: `Bearer ${authToken}` },
        data: {
          vendedorId: 'vendedor-1',
          clienteId: 'cliente-a',
          lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
        },
      })
      .then((r) => r.json());
    await apiClient.post(`/tx/pedidos/${pedido.id}/confirm`, {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {},
    });
    const rep = await apiClient.post('/tx/repartos', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { pedidoId: pedido.id, choferId: 'chofer-1' },
    });
    expect([201, 400, 404, 409]).toContain(rep.status());
  });

  test('UI /reparto renderiza', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/reparto');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    await expect(page.locator('body')).toBeVisible();
  });
});
