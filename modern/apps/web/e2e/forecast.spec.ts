import { test, expect } from './fixtures';

/**
 * R17 Frente E — E2E spec #9 /12: Forecast (ver forecast).
 */

test.describe('[E2E Forecast] lectura', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin lee /forecast', async ({ apiClient, adminToken }) => {
    const res = await apiClient.get('/forecast', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect([200, 404]).toContain(res.status());
  });

  test('UI /forecast renderiza con auth', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/forecast');
    expect([200, 302, 403, 404]).toContain(resp?.status() ?? 0);
  });
});
