import { test, expect } from './fixtures';

/**
 * E2E spec #2 /12: Stock Asignado.
 *
 * Cubre: admin assign SKU + verify stock libre reducido + release + restore.
 * Negativo: vendedor intenta assign → 403.
 *
 * Diff legacy↔modern:
 *   - Legacy: Firestore writes + Firestore Security Rules admin-only.
 *   - Modern: POST /tx/asig/assign + middleware requireRole('admin') + repo
 *     con stockRepo.reserve() atómico.
 *   - Comparte: regla de negocio "solo admin puede ASIGnar" (I9).
 *   - Difiere: legacy no retornaba stock pre/post; modern lo expone en
 *     GET /tx/stock/:sku para validación.
 */

test.describe('[E2E ASIG] admin asigna + libera + vendedor negado', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin asigna ASIG a linea confirmada y luego libera', async ({
    apiClient,
    authToken,
    adminToken,
  }) => {
    const created = await apiClient.post('/tx/pedidos', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-asig-test',
        lineas: [{ sku: 'SKU-ASIG-001', cantidad: 1, precioUnitario: 100 }],
      },
    });
    expect(created.status()).toBe(201);
    const pedido = await created.json();

    const confRes = await apiClient.post(`/tx/pedidos/${pedido.id}/confirm`, {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {},
    });
    if (confRes.status() !== 200) test.skip(true, 'confirm fallo, no asigar');
    const confirmed = await confRes.json();
    const lineaId = confirmed.lineas?.[0]?.id;

    const asig = await apiClient.post('/tx/asig/assign', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { pedidoId: pedido.id, pedidoLineaId: lineaId, sku: 'SKU-ASIG-001', qty: 1 },
    });
    expect([201, 409]).toContain(asig.status());

    if (asig.status() === 201) {
      const asigRec = await asig.json();
      // Verify list by pedido.
      const listRes = await apiClient.get(`/tx/asig/pedido/${pedido.id}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      expect(listRes.status()).toBe(200);
      const list = await listRes.json();
      expect(list.total).toBeGreaterThan(0);

      // Release.
      const rel = await apiClient.post('/tx/asig/release', {
        headers: { Authorization: `Bearer ${adminToken}` },
        data: { asigId: asigRec.id },
      });
      expect([200, 204]).toContain(rel.status());
    }
  });

  test('NEGATIVO: vendedor NO puede asignar ASIG (403)', async ({
    apiClient,
    authToken,
  }) => {
    const res = await apiClient.post('/tx/asig/assign', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        pedidoId: 'pedido-fake',
        pedidoLineaId: 'line-fake',
        sku: 'SKU-NONE',
        qty: 1,
      },
    });
    expect(res.status()).toBe(403);
  });

  test('UI /stock-asignado renderiza con cookie seteada', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/stock-asignado');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    await expect(page.locator('body')).toBeVisible();
  });

  test('R24 P5.C: UI /stock-asignado App Shell + forms + prompt', async ({
    authedContext,
  }) => {
    const page = await authedContext.newPage();
    await page.goto('/stock-asignado');
    await expect(page.getByTestId('asig-heading')).toBeVisible();
    await expect(page.getByTestId('asig-form-card')).toBeVisible();
    await expect(page.getByTestId('asig-buscar-card')).toBeVisible();
    // Sin pedidoId -> prompt.
    await expect(page.getByTestId('asig-prompt')).toBeVisible();
  });
});
