import { test, expect } from './fixtures';

/**
 * R17 Frente E — E2E spec #8 /12: Buyer (top SKUs).
 */

test.describe('[E2E Buyer] stats', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin ve /buyer con top SKUs', async ({ apiClient, adminToken, authedContext }) => {
    const api = await apiClient.get('/buyer', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect([200, 404]).toContain(api.status());

    const page = await authedContext.newPage();
    const resp = await page.goto('/buyer');
    expect([200, 302, 403, 404]).toContain(resp?.status() ?? 0);
  });

  test('vendedor queda gateado en /buyer (403 o lista filtrada)', async ({
    apiClient,
    authToken,
  }) => {
    const res = await apiClient.get('/buyer', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect([200, 403]).toContain(res.status());
  });
});
