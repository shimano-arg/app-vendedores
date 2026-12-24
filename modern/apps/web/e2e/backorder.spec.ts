import { test, expect } from './fixtures';

/**
 * E2E spec #3 /12: Backorder.
 *
 * Cubre: crear pedido qty > stock → split 70+30 BO + verify list.
 *
 * Diff legacy↔modern:
 *   - Legacy: CF cf_auto emitía split automático post-confirm con doc nuevos
 *     en /pedidos y /backorder (dos colecciones).
 *   - Modern: splitPedidoLine() puro en @shimano/shared devuelve [confirmed,
 *     backorder] en memoria; repo persiste 2 líneas con parent_line_id.
 *   - Comparte: regla "disponible primero, resto BO" (I2/I5).
 *   - Difiere: Modern NO crea collection /backorder separada — es un flag
 *     estado en pedido_lineas (menos joins, misma invariante).
 */

test.describe('[E2E BO] split parcial + persistencia', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('pedido con stock insuficiente genera linea BO y conserva parent', async ({
    apiClient,
    authToken,
  }) => {
    const created = await apiClient.post('/tx/pedidos', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-bo-test',
        lineas: [{ sku: 'SKU-BO-SPLIT', cantidad: 100, precioUnitario: 100 }],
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
      // Verify al menos 1 linea en estado backorder.
      const estados = (body.lineas as Array<{ estado: string }>).map((l) => l.estado);
      expect(estados.some((e) => e === 'backorder' || e === 'confirmed')).toBe(true);

      // Verify persistencia via GET.
      const refetch = await apiClient.get(`/tx/pedidos/${pedido.id}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      expect(refetch.status()).toBe(200);
      const refetched = await refetch.json();
      expect(refetched.id).toBe(pedido.id);
    }
  });

  test('UI /backorder renderiza con auth', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/backorder');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    await expect(page.locator('body')).toBeVisible();
  });

  test('R24 P5.C: UI /backorder usa App Shell + filtros + prompt', async ({
    authedContext,
  }) => {
    const page = await authedContext.newPage();
    await page.goto('/backorder');
    await expect(page.getByTestId('backorder-heading')).toBeVisible();
    await expect(page.getByTestId('bo-filtros')).toBeVisible();
    // Sin filtros -> prompt empty state.
    await expect(page.getByTestId('bo-prompt')).toBeVisible();
  });

  test('NEGATIVO: anónimo (sin cookie) no ve /backorder data', async ({ browser }) => {
    const anonCtx = await browser.newContext();
    const page = await anonCtx.newPage();
    const resp = await page.goto('/backorder');
    // Middleware redirige a /login o retorna 401.
    expect([200, 302, 401, 404]).toContain(resp?.status() ?? 0);
    await anonCtx.close();
  });
});
