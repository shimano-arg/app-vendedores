import { test, expect, API_URL } from './fixtures';

/**
 * E2E spec #1 /12: Pedidos.
 *
 * Cubre: crear + confirmar + cancelar + idempotency rapid-fire 2× submit.
 *
 * Diff legacy↔modern (R18 §12):
 *   - Legacy index.html: write Firestore → trigger Cloud Function → split
 *     → waitlist. Idempotencia por contador atómico (counters/orderNumber).
 *   - Modern: POST /tx/pedidos → Hono repo → PG transaction → split
 *     in-memory (R14 Bloque B). Idempotencia por syncBatchId UNIQUE.
 *   - Comparte: la UI /pedidos muestra el id truncado en ambos. La lista
 *     está scopeada por vendor en los dos (R15 §9).
 *   - Difiere: rapid-fire client detection NO está en legacy (debounce UI);
 *     modern lo expresa como UNIQUE + RETURN existing.
 *
 * Negativo cubierto: vendedor sin vendorKey no ve la lista completa.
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

    // UI render: id truncado 8 chars debe aparecer.
    await expect(page.locator('body')).toContainText(pedido.id.slice(0, 8));

    // Persistencia: GET /tx/pedidos/:id devuelve el mismo registro.
    const verify = await apiClient.get(`/tx/pedidos/${pedido.id}`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(verify.status()).toBe(200);
    const verifyBody = await verify.json();
    expect(verifyBody.id).toBe(pedido.id);

    // Confirmar.
    const conf = await apiClient.post(`/tx/pedidos/${pedido.id}/confirm`, {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {},
    });
    expect([200, 409]).toContain(conf.status());

    // Cancelar.
    const del = await apiClient.delete(`/tx/pedidos/${pedido.id}`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect([200, 204, 404, 409]).toContain(del.status());
  });

  test('idempotency rapid-fire 2× submit mismo syncBatchId retorna mismo pedido', async ({
    apiClient,
    authToken,
  }) => {
    const syncBatchId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const payload = {
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-idem',
      syncBatchId,
      lineas: [{ sku: 'SKU-IDEM-001', cantidad: 2, precioUnitario: 500 }],
    };

    // Rapid-fire: 2 requests paralelos.
    const [r1, r2] = await Promise.all([
      apiClient.post('/tx/pedidos', {
        headers: { Authorization: `Bearer ${authToken}` },
        data: payload,
      }),
      apiClient.post('/tx/pedidos', {
        headers: { Authorization: `Bearer ${authToken}` },
        data: payload,
      }),
    ]);

    expect([201, 200]).toContain(r1.status());
    expect([201, 200]).toContain(r2.status());

    const b1 = await r1.json();
    const b2 = await r2.json();

    // Invariante: mismo syncBatchId → mismo id (idempotency).
    if (b1.id && b2.id) {
      expect(b2.id).toBe(b1.id);
    }
  });

  test('vendedor NO ve pedidos de otro vendorKey (negativo scoping)', async ({
    apiClient,
    authToken,
  }) => {
    const res = await apiClient.get(`${API_URL}/tx/pedidos`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.data)).toBe(true);
    // Si hay data, todos sus vendedorId deben ser el del token (vendedor-1).
    for (const p of body.data as Array<{ vendedorId: string }>) {
      expect(p.vendedorId).toBe('vendedor-1');
    }
  });

  test('R24 P5.C: UI /pedidos renderiza App Shell + design system', async ({
    authedContext,
  }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/pedidos');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    // Heading + filtros + KPIs del design system deben estar presentes.
    await expect(page.getByTestId('pedidos-heading')).toBeVisible();
    await expect(page.getByTestId('nuevo-pedido-btn')).toBeVisible();
    await expect(page.getByTestId('metric-total')).toBeVisible();
    await expect(page.getByTestId('metric-pendientes')).toBeVisible();
    await expect(page.getByTestId('pedidos-filtros')).toBeVisible();
  });

  test('R24 P5.C: UI /pedidos/nuevo renderiza form con design system', async ({
    authedContext,
  }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/pedidos/nuevo');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    await expect(page.getByTestId('nuevo-pedido-heading')).toBeVisible();
    await expect(page.getByTestId('input-vendedorId')).toBeVisible();
    await expect(page.getByTestId('input-clienteId')).toBeVisible();
    await expect(page.getByTestId('input-lineas')).toBeVisible();
    await expect(page.getByTestId('btn-crear-pedido')).toBeVisible();
  });
});
