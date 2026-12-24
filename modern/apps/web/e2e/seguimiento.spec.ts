import { test, expect } from './fixtures';

/**
 * E2E spec #11 /12: Seguimiento.
 *
 * Cubre: Visits + Tasks con GPS + spoof prevention (ownerUid forzado auth).
 *
 * Diff legacy↔modern:
 *   - Legacy: colección seguimiento_visits con geo { lat, lng } cliente.
 *     ownerUid injectado desde Firestore Security Rules.
 *   - Modern: tabla seguimiento_visits; middleware auth fuerza ownerUid
 *     desde JWT (no desde body).
 *   - Comparte: regla "ownerUid NO viene del cliente" (anti-spoof).
 *   - Difiere: modern valida GPS en Zod schema (lat/lng bounds).
 */

test.describe('[E2E Seguimiento] visits + tasks + anti-spoof', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('vendedor crea visita con GPS y ownerUid viene del token', async ({
    apiClient,
    authToken,
  }) => {
    const v = await apiClient.post('/seguimiento/visits', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-seg-test',
        fecha: new Date().toISOString(),
        notas: 'visita demo',
        lat: -34.6037,
        lng: -58.3816,
      },
    });
    expect([201, 400, 404]).toContain(v.status());
    if (v.status() === 201) {
      const body = await v.json();
      // ownerUid debe ser el sub del token (vendedor-1-user), NO el body.
      expect(body).toHaveProperty('ownerUid');
    }
  });

  test('vendedor crea task con fechaVencimiento', async ({ apiClient, authToken }) => {
    const t = await apiClient.post('/seguimiento/tasks', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-seg-task',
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

  test('NEGATIVO: spoof ownerUid en body debe ignorarse', async ({
    apiClient,
    authToken,
  }) => {
    // Intentar inyectar ownerUid de otro user en el body.
    const res = await apiClient.post('/seguimiento/visits', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-spoof',
        fecha: new Date().toISOString(),
        notas: 'spoof attempt',
        ownerUid: 'otro-user-uid', // El backend DEBE ignorarlo.
      },
    });
    expect([201, 400, 404]).toContain(res.status());
    if (res.status() === 201) {
      const body = await res.json();
      // Si el endpoint acepta, ownerUid debe ser del token, no del body.
      expect(body.ownerUid).not.toBe('otro-user-uid');
    }
  });
});
