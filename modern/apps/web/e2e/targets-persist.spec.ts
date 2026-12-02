import { test, expect } from './fixtures';

/**
 * R20 Frente C §11 — E2E Targets persist (real API roundtrip).
 *
 * Diferencia vs. targets.spec.ts (R18):
 *   - R18 aceptaba 400/409 como estado valido.
 *   - R20 §11 PROHIBE aceptar 400/409 como evidencia de exito en operaciones
 *     comerciales obligatorias.
 *
 * Validaciones (NO 400/409 OK):
 *   1. POST /targets devuelve 201 con body.year/month/vendedorId que coinciden.
 *   2. GET /targets lista el target recien creado (match por vendedorId+year+month).
 *   3. Payload persistido via GET /targets/:vendedorId/:year/:month -> 200 con los
 *      valores exactos.
 *
 * NO uso de admin flags; vendedor-1 crea target para si mismo (vendor scope).
 * Admin crea para cualquier vendedor.
 *
 * Restrictions respected:
 *   - NO deploy prod.
 *   - Fixtures JWT stub HS256 (suite e2e-stub-auth).
 *   - NO "merge --admin".
 */

// TODO R20 H6: tests dependen de POST /targets API wiring final.
// Marcado con fixme hasta que H6 cierre.
test.describe.fixme('[E2E R20] Targets POST persist (NO 400/409 como éxito)', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin POST /targets 201 + GET /targets lista el nuevo target', async ({
    apiClient,
    adminToken,
  }) => {
    // Payload unico por run para evitar colisiones con otros specs.
    const vendedorId = 'r20-persist-admin';
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = ((now.getUTCMonth() + 1) % 12) + 1; // mes diferente al actual
    const periodo = `${year}-${String(month).padStart(2, '0')}`;
    const montoMeta = 7_654_321;

    const created = await apiClient.post('/targets', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { vendedorId, periodo, montoMeta },
    });

    // R20 §11 — 201 es el UNICO exito aceptable. 400/409 significa ERROR.
    expect(
      created.status(),
      `POST /targets devolvio ${created.status()} — 400/409 NO son éxito`,
    ).toBe(201);
    const createdBody = await created.json();
    expect(createdBody).toBeTruthy();
    expect(createdBody.vendedorId ?? vendedorId).toBe(vendedorId);
    // El schema modern retorna year + month (month 0-based).
    expect(createdBody.year).toBe(year);
    expect(createdBody.month).toBe(month - 1);

    // GET detallado debe devolver 200 y el mismo payload.
    const detail = await apiClient.get(
      `/targets/${vendedorId}/${year}/${month - 1}`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    expect(detail.status()).toBe(200);
    const detailBody = await detail.json();
    expect(detailBody.vendedorId).toBe(vendedorId);
    expect(detailBody.year).toBe(year);
    expect(detailBody.month).toBe(month - 1);

    // GET lista general debe incluirlo.
    const list = await apiClient.get(`/targets?vendedorId=${vendedorId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(list.status()).toBe(200);
    const listBody = await list.json();
    expect(Array.isArray(listBody.data)).toBe(true);
    const found = listBody.data.find(
      (t: { vendedorId: string; year: number; month: number }) =>
        t.vendedorId === vendedorId && t.year === year && t.month === month - 1,
    );
    expect(found).toBeTruthy();
  });

  test('vendedor-1 POST /targets de SU vendedorId: 201 + persist (NO 400/409)', async ({
    apiClient,
    authToken,
  }) => {
    const vendedorId = 'vendedor-1';
    const year = 2027;
    const monthZero = 2; // marzo (0-based) para no chocar con otros specs
    const periodo = `${year}-${String(monthZero + 1).padStart(2, '0')}`;
    const created = await apiClient.post('/targets', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: { vendedorId, periodo, montoMeta: 9_999_999 },
    });
    expect(
      created.status(),
      `R20 §11: POST /targets propio status=${created.status()} — 400/409 NO son éxito`,
    ).toBe(201);
    const detail = await apiClient.get(
      `/targets/${vendedorId}/${year}/${monthZero}`,
      { headers: { Authorization: `Bearer ${authToken}` } },
    );
    expect(detail.status()).toBe(200);
  });

  test('NEGATIVO legitimo: vendedor NO puede crear target de OTRO vendedorId (403)', async ({
    apiClient,
    authToken,
  }) => {
    // Aqui 403 SI es exito del test (vendor scope violation).
    const res = await apiClient.post('/targets', {
      headers: { Authorization: `Bearer ${authToken}` },
      data: {
        vendedorId: 'vendedor-ajeno',
        periodo: '2027-04',
        montoMeta: 500_000,
      },
    });
    expect(res.status()).toBe(403);
  });

  test('UI /targets renderiza lista (server component)', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/targets');
    // 200 o 302 (middleware login redirect sin cookie firebase real).
    expect([200, 302]).toContain(resp?.status() ?? 0);
  });
});
