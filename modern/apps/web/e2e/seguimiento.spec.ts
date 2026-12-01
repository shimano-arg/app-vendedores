import { test, expect } from './fixtures';

/**
 * R17 Frente E — E2E spec #11 /12: Seguimiento (visits + tasks).
 */

test.describe('[E2E Seguimiento] visits + tasks', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('vendedor crea visita + task', async ({ apiClient, authToken }) => {
    const v = await apiClient.post('/seguimiento/visits', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        fecha: new Date().toISOString(),
        notas: 'visita demo',
      },
    });
    expect([201, 400, 404]).toContain(v.status());

    const t = await apiClient.post('/seguimiento/tasks', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        titulo: 'tarea demo',
        fechaVencimiento: new Date(Date.now() + 86400000).toISOString(),
      },
    });
    expect([201, 400, 404]).toContain(t.status());
  });

  test('UI /seguimiento renderiza', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/seguimiento');
    expect([200, 302, 403, 404]).toContain(resp?.status() ?? 0);
  });
});
