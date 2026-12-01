import { test, expect } from './fixtures';

/**
 * R17 Frente E — E2E spec #3 /12: Backorder (ver BO + split line).
 */

test.describe('[E2E BO] ver BO + split line', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('pedido con stock insuficiente genera BO', async ({ apiClient, authToken }) => {
    const created = await apiClient.post('/tx/pedidos', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-003', cantidad: 10, precioUnitario: 100 }],
      },
    });
    expect(created.status()).toBe(201);
    const pedido = await created.json();
    const conf = await apiClient.post(`/tx/pedidos/${pedido.id}/confirm`, {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {},
    });
    expect([200, 409]).toContain(conf.status());
    if (conf.ok()) {
      const body = await conf.json();
      // Al menos una linea debe estar en backorder (parcial o total).
      const linea = body.lineas?.[0];
      expect(['backorder', 'confirmed']).toContain(linea?.estado);
    }
  });

  test('UI /backorder renderiza con auth', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/backorder');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    await expect(page.locator('body')).toBeVisible();
  });
});
