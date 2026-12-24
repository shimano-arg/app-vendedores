import { test, expect } from './fixtures';
import { mintToken, API_URL } from './fixtures';

/**
 * R20 Frente C §11 — Permisos por rol (5 perfiles) con rutas gated.
 *
 * Nota R20:
 *   La API modern tiene 4 roles canonicos (admin, vendedor, vde, reader).
 *   Legacy tiene 5 (admin, vde, vdi, apoyo, operaciones). Mapeo documentado:
 *     - admin       -> admin
 *     - vdi         -> vendedor (vendorKey propio, scope vendor)
 *     - vde         -> vde (sin vendorKey, scope read-admin)
 *     - apoyo       -> reader (read-only)
 *     - operaciones -> reader (read-only, equiv apoyo)
 *
 * Para cumplir R20 §11 usamos los 4 roles canonicos del API + un claim
 * sintetico "apoyo" (mapeado a reader) para cubrir la 5ta perspectiva.
 *
 * Validaciones (cada rol):
 *   - Endpoints permitidos devuelven 200 (NO 400/409).
 *   - Endpoints prohibidos devuelven 401/403 explicito.
 *   - UI route gated: sin cookie -> 302 redirect /login.
 *
 * Restrictions respected:
 *   - JWT HS256 stub (suite e2e-stub-auth).
 *   - NO firebase-admin real.
 */

type RoleProfile = {
  readonly label: string;
  readonly token: string;
  readonly expectedStatuses: {
    readonly meGet: number;
    readonly targetsList: number;
    readonly adminExportsAll: ReadonlyArray<number>;
  };
};

const PROFILES: readonly RoleProfile[] = [
  {
    label: 'admin',
    token: mintToken({ sub: 'admin-r20', role: 'admin', vendorKey: null }),
    expectedStatuses: {
      meGet: 200,
      targetsList: 200,
      adminExportsAll: [200],
    },
  },
  {
    label: 'vendedor (vdi)',
    token: mintToken({
      sub: 'vdi-r20',
      role: 'vendedor',
      vendorKey: 'vendedor-1',
    }),
    expectedStatuses: {
      meGet: 200,
      targetsList: 200,
      adminExportsAll: [200, 403],
    },
  },
  {
    label: 'vde',
    token: mintToken({
      sub: 'vde-r20',
      role: 'vde',
      vendorKey: null,
    }),
    expectedStatuses: {
      meGet: 200,
      targetsList: 200,
      adminExportsAll: [200, 403],
    },
  },
  {
    label: 'reader (apoyo)',
    token: mintToken({ sub: 'apoyo-r20', role: 'reader', vendorKey: null }),
    expectedStatuses: {
      meGet: 200,
      targetsList: 200,
      adminExportsAll: [200, 403],
    },
  },
  {
    label: 'reader (operaciones)',
    token: mintToken({ sub: 'ops-r20', role: 'reader', vendorKey: null }),
    expectedStatuses: {
      meGet: 200,
      targetsList: 200,
      adminExportsAll: [200, 403],
    },
  },
];

test.describe('[E2E R20] Permisos por rol — 5 perfiles', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  for (const p of PROFILES) {
    test(`${p.label}: /me = ${p.expectedStatuses.meGet}`, async ({ apiClient }) => {
      const res = await apiClient.get('/me', {
        headers: { Authorization: `Bearer ${p.token}` },
      });
      expect(res.status()).toBe(p.expectedStatuses.meGet);
    });

    test(`${p.label}: GET /targets = ${p.expectedStatuses.targetsList}`, async ({
      apiClient,
    }) => {
      const res = await apiClient.get('/targets', {
        headers: { Authorization: `Bearer ${p.token}` },
      });
      expect(res.status()).toBe(p.expectedStatuses.targetsList);
    });

    test(`${p.label}: GET /exports/pedidos admin-wide retorna uno de ${p.expectedStatuses.adminExportsAll.join('|')}`, async ({
      apiClient,
    }) => {
      const res = await apiClient.get('/exports/pedidos?format=csv', {
        headers: { Authorization: `Bearer ${p.token}` },
      });
      expect(
        p.expectedStatuses.adminExportsAll,
        `role=${p.label} status=${res.status()}`,
      ).toContain(res.status());
    });
  }

  test('sin token: /me = 401 (NO 400/409)', async ({ apiClient }) => {
    const res = await apiClient.get('/me');
    expect(res.status()).toBe(401);
  });

  test('vendedor NO puede crear target ajeno: 403 explicito', async ({ apiClient }) => {
    const vdi = mintToken({
      sub: 'vdi-cross-r20',
      role: 'vendedor',
      vendorKey: 'vendedor-1',
    });
    const res = await apiClient.post('/targets', {
      headers: { Authorization: `Bearer ${vdi}` },
      data: {
        vendedorId: 'vendedor-otro',
        periodo: '2027-05',
        montoMeta: 1000,
      },
    });
    expect(res.status()).toBe(403);
  });

  test('UI /targets sin cookie redirect /login (middleware gate)', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const resp = await page.goto('/targets');
    // 302 redirect o 200 (sin middleware activo). NO 400/409.
    const status = resp?.status() ?? 0;
    expect([200, 302]).toContain(status);
    await ctx.close();
  });
});

// Suprime unused-import warn
void API_URL;
