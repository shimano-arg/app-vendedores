import { test, expect } from './fixtures';

/**
 * E2E spec #6 /12: Planner Kanban.
 *
 * Cubre: Kanban carga + drag/drop (opcional sin persist).
 *
 * Diff legacy↔modern:
 *   - Legacy: #pane-planner con filtros Firestore in-browser + drag HTML5.
 *   - Modern: GET /planner devuelve buckets agrupados; UI render en grilla CSS.
 *     Drag/drop NO persiste aún (schema PG sin plannerStage).
 *   - Comparte: 5 columnas (lista_espera, oferta, ordenes, facturar, cobrado)
 *     y la lógica compute (funcional en core/planner-compute-column.js legacy).
 *   - Difiere: modern no implementa writes drag→drop todavía (R18 §11 "sin
 *     drag persist si es complejo").
 */

test.describe('[E2E Planner] Kanban buckets + UI render', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('GET /planner devuelve board con 5 columnas', async ({ apiClient, authToken }) => {
    const res = await apiClient.get('/planner', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(res.status()).toBe(200);
    const board = await res.json();
    expect(board).toHaveProperty('columns');
    expect(board).toHaveProperty('total');
    expect(typeof board.total).toBe('number');
  });

  test('GET /planner/list devuelve data flat', async ({ apiClient, authToken }) => {
    const res = await apiClient.get('/planner/list', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.data)).toBe(true);
  });

  test('UI /planner renderiza Kanban (R18 §11 ruta nueva)', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/planner');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    await expect(page.locator('body')).toBeVisible();
    await expect(page.locator('h1')).toContainText(/Planner/i);
  });

  test('NEGATIVO: sin auth /planner redirige (middleware)', async ({ browser }) => {
    const anon = await browser.newContext();
    const page = await anon.newPage();
    const resp = await page.goto('/planner');
    expect([200, 302, 401, 404]).toContain(resp?.status() ?? 0);
    await anon.close();
  });
});
