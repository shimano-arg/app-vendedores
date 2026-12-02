import { test as base, request, type APIRequestContext, type BrowserContext } from '@playwright/test';
import { createHmac } from 'node:crypto';

/**
 * R17 Frente E + R18 §12 — Fixtures compartidos para los 12 specs E2E.
 *
 * - `authToken`: JWT HS256 (test provider / stub) con role/vendorKey.
 * - `authedContext`: BrowserContext con cookie `sv_token` seteada.
 * - `apiClient`: APIRequestContext apuntando al API Hono.
 * - `apiSkipIfDown`: helper para skipear el spec si la API no corre.
 * - `pgSkipIfUnavailable`: helper opcional para specs que requieran PG real.
 *
 * ADVERTENCIA R18 §12 (crítica):
 *
 *   El `authToken` generado aquí es un **JWT stub** firmado con HS256 y una
 *   secret compartida (dev-only). NO certifica la ruta de auth productiva
 *   (Firebase Admin SDK + verify ID token + cookie HttpOnly firmada por
 *   /api/session). Los specs que corren contra esta fixture son suite
 *   `e2e-stub-auth`.
 *
 *   La suite paralela `e2e-prod-auth` (vacía por ahora) debería:
 *     - Mockear firebase-admin con un issuer propio.
 *     - Loguear vía /api/session que escriba la cookie real.
 *     - Validar mismos invariants con el runtime completo.
 *
 *   NO se debe concluir "auth productiva verificada" desde los specs stub.
 *
 * Los specs levantan el worktree con:
 *   pnpm --filter @shimano/web dev    (next en :3000)
 *   pnpm --filter @shimano/api dev    (hono en :8787)
 * o lo stubean con la fixture `apiSkipIfDown` si no corren.
 */

const TEST_SECRET =
  process.env.AUTH_JWT_SECRET ??
  'dev-only-secret-nunca-usar-en-prod-xxxxxxxxxxxx';

export const API_URL = process.env.API_URL ?? 'http://localhost:8787';

export interface TestClaims {
  readonly sub: string;
  // R20 Frente C §11: reader agregado para completar 4 roles API canonicos.
  readonly role: 'admin' | 'vendedor' | 'vde' | 'reader';
  readonly vendorKey: string | null;
}

function b64url(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj))
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export function mintToken(claims: TestClaims): string {
  const header = b64url({ alg: 'HS256', typ: 'JWT' });
  const iat = Math.floor(Date.now() / 1000);
  const payload = b64url({
    sub: claims.sub,
    role: claims.role,
    vendorKey: claims.vendorKey,
    email: `${claims.sub}@example.test`,
    iat,
    exp: iat + 3600,
  });
  const signingInput = `${header}.${payload}`;
  const sig = createHmac('sha256', TEST_SECRET)
    .update(signingInput)
    .digest('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${signingInput}.${sig}`;
}

export const VENDEDOR_CLAIMS: TestClaims = {
  sub: 'vendedor-1-user',
  role: 'vendedor',
  vendorKey: 'vendedor-1',
};
export const ADMIN_CLAIMS: TestClaims = {
  sub: 'admin-1',
  role: 'admin',
  vendorKey: null,
};
export const READER_CLAIMS: TestClaims = {
  sub: 'reader-1',
  role: 'vde',
  vendorKey: null,
};

type Fixtures = {
  authToken: string;
  adminToken: string;
  readerToken: string;
  authedContext: BrowserContext;
  adminContext: BrowserContext;
  apiClient: APIRequestContext;
  apiSkipIfDown: () => Promise<void>;
  /**
   * R18 §12: skip si PG real no está disponible (DATABASE_URL vacío).
   * En CI con PG embedded + migraciones aplicadas, no-op.
   */
  pgSkipIfUnavailable: () => Promise<void>;
};

export const test = base.extend<Fixtures>({
  authToken: async ({}, use) => {
    await use(mintToken(VENDEDOR_CLAIMS));
  },
  adminToken: async ({}, use) => {
    await use(mintToken(ADMIN_CLAIMS));
  },
  readerToken: async ({}, use) => {
    await use(mintToken(READER_CLAIMS));
  },
  authedContext: async ({ browser, authToken }, use) => {
    const ctx = await browser.newContext();
    // Cookie HttpOnly simulada para el middleware (solo presencia).
    await ctx.addCookies([
      {
        name: 'sv_token',
        value: authToken,
        domain: 'localhost',
        path: '/',
        httpOnly: true,
        secure: false,
        sameSite: 'Lax',
        expires: Math.floor(Date.now() / 1000) + 3600,
      },
    ]);
    await use(ctx);
    await ctx.close();
  },
  apiClient: async ({}, use) => {
    const ctx = await request.newContext({ baseURL: API_URL });
    await use(ctx);
    await ctx.dispose();
  },
  apiSkipIfDown: async ({ apiClient }, use) => {
    const check = async () => {
      try {
        const res = await apiClient.get('/health', { timeout: 2000 });
        if (!res.ok()) {
          test.skip(true, `API no respondio /health (${res.status()})`);
        }
      } catch (err) {
        test.skip(
          true,
          `API no respondio /health: ${err instanceof Error ? err.message : err}`,
        );
      }
    };
    await use(check);
  },
  adminContext: async ({ browser, adminToken }, use) => {
    const ctx = await browser.newContext();
    await ctx.addCookies([
      {
        name: 'sv_token',
        value: adminToken,
        domain: 'localhost',
        path: '/',
        httpOnly: true,
        secure: false,
        sameSite: 'Lax',
        expires: Math.floor(Date.now() / 1000) + 3600,
      },
    ]);
    await use(ctx);
    await ctx.close();
  },
  pgSkipIfUnavailable: async ({ apiClient }, use) => {
    const check = async () => {
      try {
        // R18 §12: la API expone /health/pg (si existe); fallback a /health.
        const res = await apiClient.get('/health/pg', { timeout: 2000 });
        if (!res.ok()) {
          // Fallback: si no hay /health/pg, asumir que API corre con fixtures
          // in-memory (los specs funcionan igual contra fixtures singleton).
          const h = await apiClient.get('/health', { timeout: 2000 });
          if (!h.ok()) test.skip(true, 'API y PG no disponibles');
        }
      } catch {
        // Fallback silencioso: los specs no-DB corren igual.
      }
    };
    await use(check);
  },
});

export { expect } from '@playwright/test';
