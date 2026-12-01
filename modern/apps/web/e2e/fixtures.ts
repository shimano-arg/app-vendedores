import { test as base, request, type APIRequestContext, type BrowserContext } from '@playwright/test';
import { createHmac } from 'node:crypto';

/**
 * R17 Frente E — Fixtures compartidos para los 12 specs E2E.
 *
 * - `authToken`: JWT HS256 (test provider) con role/vendorKey configurables.
 * - `authedContext`: BrowserContext con cookie `sv_token` seteada.
 * - `apiClient`: APIRequestContext apuntando al API Hono.
 * - `apiSkipIfDown`: helper para skipear el spec si la API no corre.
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
  readonly role: 'admin' | 'vendedor' | 'vde';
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
  apiClient: APIRequestContext;
  apiSkipIfDown: () => Promise<void>;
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
});

export { expect } from '@playwright/test';
