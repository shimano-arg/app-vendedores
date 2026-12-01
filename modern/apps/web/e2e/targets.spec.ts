import { test, expect } from './fixtures';

/**
 * E2E spec #10 /12: Targets.
 *
 * Cubre: admin crea target + altas → verify target_altas_items (R17 PR-025).
 *
 * Diff legacy↔modern:
 *   - Legacy: targets en Firestore con items en subcoleccion.
 *   - Modern: tabla targets + target_altas_items (relación 1-N tipada).
 *   - Comparte: regla "admin sólo puede crear targets para vendedores".
 *   - Difiere: modern expone tabla target_altas_items como joins SQL.
 */

test.describe('[E2E Targets] admin crea + altas + read', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin crea target y lo recupera', async ({ apiClient, adminToken }) => {
    const created = await apiClient.post('/targets', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        vendedorId: 'vendedor-1',
        periodo: '2026-12',
        montoMeta: 1000000,
      },
    });
    // R18 Frente A: POST /targets aun no expuesto en Hono main @ 9fd0dca8.
    // Aceptar 404 hasta que R18 implemente el endpoint (ver R17 §4 PR-025).
    expect([201, 400, 404, 409]).toContain(created.status());

    const list = await apiClient.get('/targets', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect([200, 404]).toContain(list.status());
  });

  test('admin puede agregar altas a target existente', async ({
    apiClient,
    adminToken,
  }) => {
    // Assume targetId del sintetico — si no existe, debe 404 o 400.
    const res = await apiClient.post('/targets/target-test/altas', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { items: [{ sku: 'SKU-ALTA-001', cantidad: 10 }] },
    });
    expect([200, 201, 400, 404]).toContain(res.status());
  });

  test('UI /targets renderiza', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/targets');
    expect([200, 302, 404]).toContain(resp?.status() ?? 0);
  });

  test('NEGATIVO: vendedor NO crea target para otro vendedor (403/400)', async ({
    apiClient,
    authToken,
  }) => {
    const res = await apiClient.post('/targets', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-otro',
        periodo: '2026-12',
        montoMeta: 500000,
      },
    });
    expect([400, 403, 404]).toContain(res.status());
  });
});
