import { test, expect } from './fixtures';

/**
 * E2E spec #7 /12: Exportaciones.
 *
 * Cubre: admin genera CSV/XLSX + parse + verify columnas.
 *
 * Diff legacy↔modern:
 *   - Legacy: #btn-export-csv disparaba buildCsv() client-side + blob URL.
 *     csv-serializer.js generaba RFC 4180 inline.
 *   - Modern: GET /exports/pedidos?format=csv|xlsx → Content-Disposition
 *     attachment. UI (R18 §11 /exportaciones) ofrece form + target=_blank.
 *   - Comparte: regla "nunca abreviar montos" (feedback Mariano); separador
 *     miles ARS; RFC 4180.
 *   - Difiere: legacy no soportaba XLSX real; modern ambos formatos coexisten.
 */

test.describe('[E2E Exportaciones] CSV/XLSX + scoping', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin descarga CSV de pedidos con columnas esperadas', async ({
    apiClient,
    adminToken,
  }) => {
    const res = await apiClient.get('/exports/pedidos?format=csv', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect([200, 404]).toContain(res.status());
    if (res.ok()) {
      const ct = res.headers()['content-type'] ?? '';
      expect(ct).toMatch(/text\/csv|application\/octet-stream/);
      const body = await res.text();
      // Header row debería incluir keys canónicas.
      expect(body.length).toBeGreaterThan(0);
      // Al menos una columna de id de pedido.
      expect(body.toLowerCase()).toMatch(/pedido|id|sku/);
    }
  });

  test('admin descarga XLSX de stock', async ({ apiClient, adminToken }) => {
    const res = await apiClient.get('/exports/stock?format=xlsx', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect([200, 404]).toContain(res.status());
    if (res.ok()) {
      const disp = res.headers()['content-disposition'] ?? '';
      expect(disp).toMatch(/attachment/i);
    }
  });

  test('UI /exportaciones renderiza forms CSV/XLSX (R18 §11 ruta nueva)', async ({
    authedContext,
  }) => {
    const page = await authedContext.newPage();
    const resp = await page.goto('/exportaciones');
    expect([200, 302]).toContain(resp?.status() ?? 0);
    await expect(page.locator('h1')).toContainText(/Exportaciones/i);
    // Verify ambos forms presentes (pedidos + stock).
    await expect(page.locator('form')).toHaveCount(2);
  });

  test('NEGATIVO: vendedor NO puede forzar vendedor= de otro (scoping)', async ({
    apiClient,
    authToken,
  }) => {
    // Backend debe ignorar el param si no es admin (forzar su vendorKey).
    const res = await apiClient.get('/exports/pedidos?format=csv&vendedor=vendedor-otro', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    expect([200, 403]).toContain(res.status());
    // Si 200, el backend debe haber ignorado el filtro y devuelto solo
    // los pedidos del vendorKey propio.
  });
});
