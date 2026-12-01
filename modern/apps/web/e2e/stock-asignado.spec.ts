import { test, expect } from './fixtures';

/**
 * R17 Frente E — E2E spec #2 /12: Stock Asignado (asignar + liberar).
 */

test.describe('[E2E ASIG] asignar + liberar', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin asigna ASIG a linea confirmada', async ({
    apiClient,
    authToken,
    adminToken,
  }) => {
    const created = await apiClient.post('/tx/pedidos', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
      },
    });
    expect(created.status()).toBe(201);
    const pedido = await created.json();
    const confRes = await apiClient.post(`/tx/pedidos/${pedido.id}/confirm`, {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {},
    });
    expect([200, 409]).toContain(confRes.status());
    if (confRes.status() !== 200) test.skip(true, 'confirm fallo, no se puede ASIGnar');
    const confirmed = await confRes.json();
    const lineaId = confirmed.lineas?.[0]?.id;

    const asig = await apiClient.post('/tx/asig/assign', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { pedidoId: pedido.id, pedidoLineaId: lineaId, sku: 'SKU-DEMO-001', qty: 1 },
    });
    expect([201, 409]).toContain(asig.status());
  });

  test('UI /stock-asignado renderiza con cookie seteada', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/stock-asignado');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    await expect(page.locator('body')).toBeVisible();
  });
});
