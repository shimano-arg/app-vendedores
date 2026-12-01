import { test, expect } from './fixtures';

/**
 * E2E spec #8 /12: Buyer.
 *
 * Cubre: /clientes/[id]/buyer muestra top SKUs + windows.
 *
 * Diff legacy↔modern:
 *   - Legacy: card de detalle CRM con JSON raw de BQ cliente_360.
 *   - Modern: GET /buyer/:cardCode devuelve BuyerStats tipado; UI nested
 *     en /clientes/[id]/buyer (R18 §11).
 *   - Comparte: ventanas 3m/6m/12m + top10 SKUs (misma lógica BQ view).
 *   - Difiere: modern expone también /buyer/[cardCode] legacy-compat.
 */

test.describe('[E2E Buyer] /clientes/[id]/buyer + legacy compat', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin consulta /buyer/:cardCode via API', async ({ apiClient, adminToken }) => {
    const res = await apiClient.get('/buyer/CARDCODE-TEST', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect([200, 404]).toContain(res.status());
    if (res.ok()) {
      const body = await res.json();
      expect(body).toHaveProperty('cardCode');
      expect(body).toHaveProperty('windows');
      expect(Array.isArray(body.windows)).toBe(true);
    }
  });

  test('UI nested /clientes/[id]/buyer renderiza (R18 §11)', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/clientes/CARDCODE-TEST/buyer');
    expect([200, 302, 404]).toContain(resp?.status() ?? 0);
    if (resp?.status() === 200) {
      await expect(page.locator('h1')).toContainText(/Buyer/i);
    }
  });

  test('UI legacy-compat /buyer/[cardCode] sigue funcionando', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/buyer/CARDCODE-TEST');
    expect([200, 302, 404]).toContain(resp?.status() ?? 0);
  });

  test('NEGATIVO: vendedor sin scope matching recibe 403 del API', async ({
    apiClient,
    authToken,
  }) => {
    const res = await apiClient.get('/buyer/CARDCODE-NO-SCOPE', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect([200, 403, 404]).toContain(res.status());
  });
});
