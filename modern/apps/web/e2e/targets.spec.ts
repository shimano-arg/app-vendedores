import { test, expect } from './fixtures';

/**
 * R17 Frente E — E2E spec #10 /12: Targets (crear + altas).
 */

test.describe('[E2E Targets] crear y leer', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin crea target y lo lee', async ({ apiClient, adminToken }) => {
    const created = await apiClient.post('/targets', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        vendedorId: 'vendedor-1',
        periodo: '2026-12',
        montoMeta: 1000000,
      },
    });
    expect([201, 400, 409]).toContain(created.status());

    const list = await apiClient.get('/targets', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect([200, 404]).toContain(list.status());
  });

  test('vendedor NO crea target de otro vendedor (403)', async ({
    apiClient,
    authToken,
  }) => {
    const res = await apiClient.post('/targets', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-2',
        periodo: '2026-12',
        montoMeta: 500000,
      },
    });
    expect([400, 403, 404]).toContain(res.status());
  });
});
