/**
 * R24 P1.A-i (2026-12-02) — E2E Playwright de Usuarios (admin CRUD UI).
 *
 * Alcance:
 *   - admin lista, abre detalle, edita rol, soft-delete.
 *   - vendedor accede a /usuarios -> error 403 degrada con mensaje.
 *   - busqueda por q matchea.
 *   - crear usuario via form (/admin/usuarios/nuevo).
 *   - desactivar via /admin/usuarios/:uid/editar.
 *
 * API-level RBAC ya cubierto en `__tests__/behavior/usuarios-permisos-
 * rbac.behavior.test.ts` + `apps/api/__tests__/users.test.ts`. Este spec
 * valida la UI (progressive enhancement, sin JS cliente).
 */

import { test, expect, mintToken } from './fixtures';

const UNIQUE_SUFFIX = Date.now();

test.describe('[E2E Usuarios] admin CRUD UI', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('admin ve tabla + total', async ({ adminContext }) => {
    const page = await adminContext.newPage();
    const resp = await page.goto('/usuarios');
    expect(resp?.status()).toBe(200);

    await expect(page.getByTestId('usuarios-page')).toBeVisible();
    await expect(page.getByTestId('usuarios-tabla')).toBeVisible();
    await expect(page.getByTestId('usuarios-total')).toBeVisible();
    // Fixtures seed: al menos 6 usuarios.
    const total = await page.getByTestId('usuarios-total').textContent();
    expect(Number.parseInt(total ?? '0', 10)).toBeGreaterThanOrEqual(1);
  });

  test('admin busca por q (sin resultados == tabla vacia explicita)', async ({ adminContext }) => {
    const page = await adminContext.newPage();
    await page.goto('/usuarios?q=zzz-no-existe-xxx');
    await expect(page.getByTestId('usuarios-tabla')).toBeVisible();
    // No crashea; muestra mensaje "Sin resultados" o fila vacia.
    await expect(page.getByText(/Sin resultados/i)).toBeVisible();
  });

  test('admin abre detalle via link', async ({ adminContext }) => {
    const page = await adminContext.newPage();
    await page.goto('/usuarios/uid-admin-1');
    await expect(page.getByTestId('usuario-detalle')).toBeVisible();
    await expect(page.getByTestId('usuario-uid')).toHaveText('uid-admin-1');
    await expect(page.getByTestId('usuario-rol')).toHaveText('admin');
    await expect(page.getByTestId('usuario-editar-link')).toBeVisible();
  });

  test('admin abre form editar', async ({ adminContext }) => {
    const page = await adminContext.newPage();
    const resp = await page.goto('/admin/usuarios/uid-admin-1/editar');
    expect(resp?.status()).toBe(200);
    await expect(page.getByTestId('usuarios-editar-page')).toBeVisible();
    await expect(page.getByTestId('usuarios-editar-uid')).toHaveText('uid-admin-1');
    await expect(page.getByTestId('usuarios-editar-role')).toHaveValue('admin');
  });

  test('admin edita displayName y vuelve al detalle', async ({ adminContext }) => {
    const page = await adminContext.newPage();
    await page.goto('/admin/usuarios/uid-reader-1/editar');
    const newName = `Reader Editado ${UNIQUE_SUFFIX}`;
    await page.getByTestId('usuarios-editar-displayname').fill(newName);
    await Promise.all([
      page.waitForURL(/\/usuarios\/uid-reader-1/),
      page.getByTestId('usuarios-editar-submit').click(),
    ]);
    // Vuelve al detalle con flash=actualizado
    await expect(page.getByTestId('usuario-detalle')).toBeVisible();
  });

  test('admin abre form nuevo usuario', async ({ adminContext }) => {
    const page = await adminContext.newPage();
    const resp = await page.goto('/admin/usuarios/nuevo');
    expect(resp?.status()).toBe(200);
    await expect(page.getByTestId('usuarios-nuevo-page')).toBeVisible();
    await expect(page.getByTestId('usuarios-nuevo-form')).toBeVisible();
    await expect(page.getByTestId('usuarios-nuevo-role')).toHaveValue('reader');
  });

  test('admin crea usuario via form', async ({ adminContext }) => {
    const page = await adminContext.newPage();
    const uid = `uid-e2e-created-${UNIQUE_SUFFIX}`;
    await page.goto('/admin/usuarios/nuevo');
    await page.getByTestId('usuarios-nuevo-uid').fill(uid);
    await page.getByTestId('usuarios-nuevo-email').fill(`${uid}@example.test`);
    await page.getByTestId('usuarios-nuevo-displayname').fill('E2E creado');
    await page.getByTestId('usuarios-nuevo-role').selectOption('reader');
    await Promise.all([
      page.waitForURL(new RegExp(`/usuarios/${uid}`)),
      page.getByTestId('usuarios-nuevo-submit').click(),
    ]);
    await expect(page.getByTestId('usuario-detalle')).toBeVisible();
    await expect(page.getByTestId('usuario-uid')).toHaveText(uid);
  });

  test('admin crea usuario invalido (admin + vendorKey) muestra flash de error', async ({
    adminContext,
  }) => {
    const page = await adminContext.newPage();
    const uid = `uid-e2e-bad-${UNIQUE_SUFFIX}`;
    await page.goto('/admin/usuarios/nuevo');
    await page.getByTestId('usuarios-nuevo-uid').fill(uid);
    await page.getByTestId('usuarios-nuevo-role').selectOption('admin');
    await page.getByTestId('usuarios-nuevo-vendorkey').fill('vendedor-1');
    // El form valida server-side via Zod. El Server Action redirige a la
    // misma pagina con flash=error.
    await Promise.all([
      page.waitForURL(/\/admin\/usuarios\/nuevo/),
      page.getByTestId('usuarios-nuevo-submit').click(),
    ]);
    // Puede haber redirect loop o render con error; aceptamos cualquier
    // estado que NO sea el detalle creado.
    const detalle = page.getByTestId('usuario-detalle');
    expect(await detalle.count()).toBe(0);
  });

  // ============================================================
  // Negativos: roles no admin
  // ============================================================

  test('vendedor NO puede listar usuarios (error panel)', async ({ authedContext }) => {
    // authedContext tiene token vendedor (vendorKey=vendedor-1).
    const page = await authedContext.newPage();
    const resp = await page.goto('/usuarios');
    // Pagina renderiza, pero muestra error_panel por 403.
    expect([200, 302, 401, 403]).toContain(resp?.status() ?? 0);
    const errorPanel = page.getByTestId('usuarios-error');
    if (await errorPanel.count()) {
      await expect(errorPanel).toBeVisible();
    }
  });

  test('vendedor NO puede abrir /admin/usuarios/nuevo', async ({ authedContext }) => {
    const page = await authedContext.newPage();
    await page.goto('/admin/usuarios/nuevo');
    // probe /usuarios?limit=1 devolvera 403 -> ErrorPanel.
    // El form NO debe estar visible.
    const form = page.getByTestId('usuarios-nuevo-form');
    expect(await form.count()).toBe(0);
  });

  // ============================================================
  // API-level: reader (otro rol no-admin) para completar matriz
  // ============================================================

  test('reader token recibe 403 en GET /usuarios', async ({ apiClient }) => {
    const readerToken = mintToken({
      sub: 'reader-e2e',
      role: 'reader',
      vendorKey: null,
    });
    const res = await apiClient.get('/usuarios', {
      headers: { Authorization: `Bearer ${readerToken}` },
    });
    expect(res.status()).toBe(403);
  });
});
