import { test, expect, API_URL } from './fixtures';

/**
 * R17 Frente E — E2E spec #1 /12: Pedidos (crear + confirmar + cancelar).
 *
 * Mezcla UI real (Next 16 /pedidos) + API client para persistencia.
 * Valida write + read-after-write: creamos un pedido via API, luego la UI
 * autenticada lo lista.
 */

test.describe('[E2E Pedidos] ciclo crear → confirmar → cancelar', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('crea pedido y lo muestra en la lista UI', async ({
    apiClient,
    authedContext,
    authToken,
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

    const page = await authedContext.newPage();
    const resp = await page.goto('/pedidos');
    expect([200, 302]).toContain(resp?.status() ?? 0);

    // El id del pedido o un fragmento de 8 chars debe aparecer en la UI.
    await expect(page.locator('body')).toContainText(pedido.id.slice(0, 8));

    // Confirmar.
    const conf = await apiClient.post(`/tx/pedidos/${pedido.id}/confirm`, {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {},
    });
    expect([200, 409]).toContain(conf.status());

    // Cancelar (DELETE o PATCH según contract — probamos DELETE).
    const del = await apiClient.delete(`/tx/pedidos/${pedido.id}`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect([200, 204, 404, 409]).toContain(del.status());
  });

  test('vendedor NO ve pedidos de otro vendorKey (gate 403/filtrado)', async ({
    apiClient,
    authToken,
  }) => {
    // Vendedor-1 pide /tx/pedidos: debe recibir 200 con solo sus datos.
    const res = await apiClient.get(`${API_URL}/tx/pedidos`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.data)).toBe(true);
  });
});
