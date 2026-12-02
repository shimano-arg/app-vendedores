/**
 * R21 Frente A — Playwright E2E Usuarios y Permisos (5 roles sinteticos).
 *
 * Objetivo (R21 §4):
 *   - 5 roles (admin, vdi, vde, apoyo, operaciones).
 *   - Para cada rol:
 *     - Login (via JWT stub en fixtures).
 *     - Rutas permitidas => 200.
 *     - Rutas prohibidas => 403 (NO 500, NO redirect loop).
 *     - Operaciones permitidas => PG write exitoso (verify via GET).
 *     - Operaciones prohibidas => 403.
 *
 * Complementa `modern/apps/api/__tests__/behavior/usuarios-permisos-rbac.behavior.test.ts`
 * (vitest contra `buildApp()`). Playwright puede skipearse (apiSkipIfDown)
 * si el stack no esta arriba; el behavior test cubre la misma matriz y
 * siempre corre en CI.
 *
 * Nota contrato legacy:
 *   Los roles 'apoyo' y 'operaciones' NO estan declarados en
 *   `firestore.rules` ni en `functions/index.js` (solo admin/gerente/
 *   vendedor/interno/viewer). En API modern ambos mapean a `reader`
 *   (share identicos permisos). Verificado en behavior test, y reflejado
 *   aqui con dos subs distintos sobre el mismo rol canonico.
 */

import { test, expect, mintToken } from '../../e2e/fixtures';

const TOKENS = {
  admin: mintToken({ sub: 'r21-admin-ui', role: 'admin', vendorKey: null }),
  vdi: mintToken({ sub: 'r21-vdi-ui', role: 'vendedor', vendorKey: 'vendedor-1' }),
  vde: mintToken({ sub: 'r21-vde-ui', role: 'vde', vendorKey: null }),
  apoyo: mintToken({ sub: 'r21-apoyo-ui', role: 'reader', vendorKey: null }),
  operaciones: mintToken({
    sub: 'r21-operaciones-ui',
    role: 'reader',
    vendorKey: null,
  }),
};

type RoleName = keyof typeof TOKENS;
const ALL_ROLES: readonly RoleName[] = [
  'admin',
  'vdi',
  'vde',
  'apoyo',
  'operaciones',
];

test.describe('[E2E R21 Usuarios+Permisos] 5 perfiles contra API Hono real', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  // ===================================================================
  // Rutas permitidas: todos los roles (incluido reader) pueden leer
  // los endpoints base.
  // ===================================================================
  for (const role of ALL_ROLES) {
    test(`[${role}] GET /me = 200`, async ({ apiClient }) => {
      const res = await apiClient.get('/me', {
        headers: { Authorization: `Bearer ${TOKENS[role]}` },
      });
      expect(res.status(), `${role} /me = ${res.status()}`).toBe(200);
    });

    test(`[${role}] GET /targets = 200`, async ({ apiClient }) => {
      const res = await apiClient.get('/targets', {
        headers: { Authorization: `Bearer ${TOKENS[role]}` },
      });
      expect(res.status()).toBe(200);
    });

    test(`[${role}] GET /tx/pedidos = 200`, async ({ apiClient }) => {
      const res = await apiClient.get('/tx/pedidos', {
        headers: { Authorization: `Bearer ${TOKENS[role]}` },
      });
      expect(res.status()).toBe(200);
    });

    test(`[${role}] GET /notifications = 200`, async ({ apiClient }) => {
      const res = await apiClient.get('/notifications', {
        headers: { Authorization: `Bearer ${TOKENS[role]}` },
      });
      expect(res.status()).toBe(200);
    });

    test(`[${role}] GET /planner = 200`, async ({ apiClient }) => {
      const res = await apiClient.get('/planner', {
        headers: { Authorization: `Bearer ${TOKENS[role]}` },
      });
      expect(res.status()).toBe(200);
    });
  }

  // ===================================================================
  // Rutas prohibidas: admin-only.
  // ===================================================================
  test('[admin] GET /usuarios = 200', async ({ apiClient }) => {
    const res = await apiClient.get('/usuarios', {
      headers: { Authorization: `Bearer ${TOKENS.admin}` },
    });
    expect(res.status()).toBe(200);
  });

  for (const role of ['vdi', 'vde', 'apoyo', 'operaciones'] as const) {
    test(`[${role}] GET /usuarios = 403 (admin-only)`, async ({ apiClient }) => {
      const res = await apiClient.get('/usuarios', {
        headers: { Authorization: `Bearer ${TOKENS[role]}` },
      });
      expect(res.status()).toBe(403);
    });
  }

  // ===================================================================
  // Operaciones write permitidas por rol.
  // ===================================================================
  test('[admin] POST /tx/repartos crea reparto (admin-only, 201)', async ({
    apiClient,
  }) => {
    const res = await apiClient.post('/tx/repartos', {
      headers: { Authorization: `Bearer ${TOKENS.admin}` },
      data: { ruta: `RUTA-UI-${Date.now()}`, fechaSalida: '2027-02-01' },
    });
    expect(res.status()).toBe(201);
  });

  for (const role of ['vdi', 'vde', 'apoyo', 'operaciones'] as const) {
    test(`[${role}] POST /tx/repartos = 403 (admin-only)`, async ({ apiClient }) => {
      const res = await apiClient.post('/tx/repartos', {
        headers: { Authorization: `Bearer ${TOKENS[role]}` },
        data: { ruta: `RUTA-${role}`, fechaSalida: '2027-02-01' },
      });
      expect(res.status(), `${role} => ${res.status()}, debe 403`).toBe(403);
    });
  }

  // ===================================================================
  // R22 Frente C (2026-12-02): write /targets es admin-ONLY (equiv legacy
  // `isAdminOrGerente()`). vdi/vde/reader NO pueden POST aunque sea su
  // propio vendor (contrato legacy admin-only para create/update/delete).
  // ===================================================================
  test('[vdi] POST /targets de SU vendor = 403 (R22 §7 admin-only)', async ({
    apiClient,
  }) => {
    const res = await apiClient.post('/targets', {
      headers: { Authorization: `Bearer ${TOKENS.vdi}` },
      data: {
        vendedorId: 'vendedor-1',
        periodo: '2027-08',
        montoMeta: 123_456,
      },
    });
    expect(
      res.status(),
      `[vdi] POST status=${res.status()} — R22 §7 admin-only`,
    ).toBe(403);
  });

  test('[vdi] POST /targets ajeno = 403 (role_not_allowed; NO vendor_scope_violation)', async ({
    apiClient,
  }) => {
    const res = await apiClient.post('/targets', {
      headers: { Authorization: `Bearer ${TOKENS.vdi}` },
      data: {
        vendedorId: 'vendedor-otro',
        periodo: '2027-08',
        montoMeta: 500_000,
      },
    });
    expect(res.status()).toBe(403);
    const body = (await res.json()) as { error: string; code?: string };
    expect(body.code).toBe('role_not_allowed');
  });

  test('[apoyo] POST /targets = 403 (R22 §7 fix H1; NO 201 DRIFT)', async ({
    apiClient,
  }) => {
    const res = await apiClient.post('/targets', {
      headers: { Authorization: `Bearer ${TOKENS.apoyo}` },
      data: {
        vendedorId: 'vendedor-1',
        periodo: '2027-09',
        montoMeta: 999_999,
      },
    });
    expect(
      res.status(),
      `[apoyo] POST status=${res.status()} — R22 §7 admin-only`,
    ).toBe(403);
  });

  // ===================================================================
  // Sin auth: 401 (NO redirect loop en API).
  // ===================================================================
  test('sin token: /me = 401 explicito (no 500, no redirect loop)', async ({
    apiClient,
  }) => {
    const res = await apiClient.get('/me');
    expect(res.status()).toBe(401);
  });

  // ===================================================================
  // CONTRATO R21: apoyo == operaciones (reader shared permissions).
  // ===================================================================
  test('CONTRATO: apoyo y operaciones devuelven mismo status en todos los endpoints', async ({
    apiClient,
  }) => {
    const endpoints = [
      '/me',
      '/targets',
      '/tx/pedidos',
      '/notifications',
      '/planner',
      '/seguimiento/visits',
      '/usuarios',
      '/buyer',
    ];
    for (const ep of endpoints) {
      const a = await apiClient.get(ep, {
        headers: { Authorization: `Bearer ${TOKENS.apoyo}` },
      });
      const o = await apiClient.get(ep, {
        headers: { Authorization: `Bearer ${TOKENS.operaciones}` },
      });
      expect(
        a.status(),
        `apoyo ${ep}=${a.status()} ≠ operaciones ${o.status()}`,
      ).toBe(o.status());
    }
  });
});
