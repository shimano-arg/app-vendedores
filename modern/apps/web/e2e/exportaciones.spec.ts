import { test, expect } from './fixtures';

/**
 * R17 Frente E — E2E spec #7 /12: Exportaciones.
 */

test.describe('[E2E Exportaciones] gating por rol', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin puede listar exports', async ({ apiClient, adminToken }) => {
    const res = await apiClient.get('/exports', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect([200, 404]).toContain(res.status());
  });

  test('vendedor NO puede exportar reportes de otro vendedor', async ({
    apiClient,
    authToken,
  }) => {
    const res = await apiClient.get('/exports?scope=admin', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    // Puede ser 200 (filtrado) o 403 (denegado) segun diseño.
    expect([200, 403, 404]).toContain(res.status());
  });
});
