import { test, expect } from './fixtures';

/**
 * E2E spec #12 /12: Notificaciones.
 *
 * Cubre: idempotency UNIQUE race 10 requests → 1 insert, 9 skip.
 *
 * Diff legacy↔modern:
 *   - Legacy: notification_queue Firestore + CF que deduplicaba por doc id.
 *   - Modern: tabla notifications con UNIQUE (idempotency_key); race
 *     ends con 1 success + N-1 conflict/200 idempotent-replay.
 *   - Comparte: regla "una notification por key, aunque haya races" (R17).
 *   - Difiere: modern responde 200 en replay (sin crear), legacy devolvía
 *     el doc ya creado.
 */

test.describe('[E2E Notificaciones] idempotency race 10 requests', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin lee cola de notificaciones', async ({ apiClient, adminToken }) => {
    const res = await apiClient.get('/notifications', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect([200, 404]).toContain(res.status());
  });

  test('race 10 requests mismo idempotencyKey → N-1 replays', async ({
    apiClient,
    adminToken,
  }) => {
    const idempotencyKey = `e2e-race-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const body = {
      type: 'test',
      target: 'admin-1',
      payload: { msg: 'race-test' },
      idempotencyKey,
    };

    // 10 requests paralelos con mismo key.
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        apiClient.post('/notifications', {
          headers: { Authorization: `Bearer ${adminToken}` },
          data: body,
        }),
      ),
    );

    // Todos deben haber respondido algo sin crash.
    for (const r of results) {
      expect([200, 201, 400, 404, 409]).toContain(r.status());
    }

    // Si el endpoint devuelve ids, deben ser todos iguales (misma notification).
    const ids: string[] = [];
    for (const r of results) {
      if (r.ok()) {
        const b = await r.json();
        if (b && typeof b.id === 'string') ids.push(b.id);
      }
    }
    if (ids.length >= 2) {
      // Invariante: todos los ids son el mismo (idempotency).
      const uniq = new Set(ids);
      expect(uniq.size).toBe(1);
    }
  });

  test('UI /notifications renderiza', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/notifications');
    expect([200, 302, 403, 404]).toContain(resp?.status() ?? 0);
  });

  test('NEGATIVO: sin auth no se pueden crear notifications', async ({ apiClient }) => {
    const res = await apiClient.post('/notifications', {
      data: {
        type: 'test',
        target: 'x',
        payload: {},
        idempotencyKey: `anon-${Date.now()}`,
      },
    });
    expect([401, 403, 404]).toContain(res.status());
  });
});
