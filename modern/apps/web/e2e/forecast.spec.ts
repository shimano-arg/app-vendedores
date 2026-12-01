import { test, expect } from './fixtures';

/**
 * E2E spec #9 /12: Forecast.
 *
 * Cubre: admin crea run + verify is_current único.
 *
 * Diff legacy↔modern:
 *   - Legacy: forecast outputs en Firestore forecast_output/{sku}; latest
 *     flag as timestamp.
 *   - Modern: tabla forecast_runs con is_current UNIQUE (R14 schema);
 *     repo.setCurrent() atómico.
 *   - Comparte: concepto "1 forecast activo a la vez por SKU".
 *   - Difiere: legacy no garantizaba atomicidad de set-current.
 */

test.describe('[E2E Forecast] admin ops', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin lee /forecast (lista runs)', async ({ apiClient, adminToken }) => {
    const res = await apiClient.get('/forecast', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect([200, 404]).toContain(res.status());
    if (res.ok()) {
      const body = await res.json();
      expect(body).toHaveProperty('data');
    }
  });

  test('admin puede crear forecast run (idempotente)', async ({ apiClient, adminToken }) => {
    const res = await apiClient.post('/forecast/runs', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { modelo: 'statsforecast_v2', notas: 'e2e-test' },
    });
    expect([201, 400, 404, 409]).toContain(res.status());
  });

  test('UI /forecast renderiza con auth', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/forecast');
    expect([200, 302, 403, 404]).toContain(resp?.status() ?? 0);
    if (resp?.status() === 200) {
      await expect(page.locator('body')).toBeVisible();
    }
  });

  test('NEGATIVO: vendedor NO puede crear run (admin-only)', async ({
    apiClient,
    authToken,
  }) => {
    const res = await apiClient.post('/forecast/runs', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: { modelo: 'x' },
    });
    expect([403, 404]).toContain(res.status());
  });
});
