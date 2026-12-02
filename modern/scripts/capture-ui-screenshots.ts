/**
 * R24 P5.H — Captura UI screenshots determinística (paridad visual).
 *
 * Objetivo:
 *   Levantar un browser Chromium headless via Playwright, loguear con un
 *   usuario sintético creado en el Firebase Auth Emulator (NO hardcoded
 *   credentials), y recorrer las 21 rutas del modern App Shell en 2
 *   viewports (desktop + mobile), guardando un PNG determinístico por
 *   cada (ruta × viewport) en `modern/docs/paridad-visual/moderno/`.
 *
 * Determinismo:
 *   - CSS reduce-motion inyectado (desactiva animaciones/transiciones).
 *   - `page.waitForLoadState('networkidle')` antes del snapshot.
 *   - `Date.now()` mockeado a un timestamp fijo (2026-12-02T00:00:00Z)
 *     via `page.addInitScript` para estabilizar renders "hoy/ahora".
 *   - `scroll` reset a top-left antes de la captura.
 *
 * Precondiciones (NO las orquestamos acá — las corre Mariano o CI):
 *   - `pnpm staging:local` levantó Postgres + API Hono + Next.js + Auth
 *     Emulator.
 *   - La API Hono en :3001 responde /health 200.
 *   - Next.js en :3000 responde /login 200.
 *
 * Variables opcionales de entorno:
 *   - PLAYWRIGHT_BASE_URL       (default http://localhost:3000)
 *   - PLAYWRIGHT_API_URL        (default http://localhost:3001)
 *   - PLAYWRIGHT_EMULATOR_HOST  (default 127.0.0.1:9099)
 *   - PLAYWRIGHT_EMAIL_PREFIX   (default mariano-r24-v2)
 *   - PLAYWRIGHT_PASSWORD       (default generado ts-based; NO hardcoded)
 *   - PLAYWRIGHT_OUT_DIR        (default modern/docs/paridad-visual/moderno)
 *
 * Correr:
 *   pnpm --filter @shimano/web exec tsx ../../scripts/capture-ui-screenshots.ts
 *   # o directamente:
 *   pnpm tsx modern/scripts/capture-ui-screenshots.ts
 *
 * SIN secretos hardcoded. El password se genera ts-based o lo provee
 * `PLAYWRIGHT_PASSWORD` desde el runner.
 */

import { chromium, devices, type Browser, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000';
const API_URL = process.env.PLAYWRIGHT_API_URL ?? 'http://localhost:3001';
const EMULATOR =
  process.env.PLAYWRIGHT_EMULATOR_HOST ?? '127.0.0.1:9099';
const PROJECT =
  process.env.GCLOUD_PROJECT ?? 'shimano-vendedores-local-demo';
const EMAIL_PREFIX = process.env.PLAYWRIGHT_EMAIL_PREFIX ?? 'mariano-r24-v2';
const OUT_DIR = resolve(
  process.env.PLAYWRIGHT_OUT_DIR ??
    'modern/docs/paridad-visual/moderno',
);

// Timestamp fijo para mockear Date.now() → determinismo render "hoy/ahora".
const FIXED_NOW_ISO = '2026-12-02T00:00:00.000Z';
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO);

interface Viewport {
  readonly key: 'desktop' | 'mobile';
  readonly width: number;
  readonly height: number;
  readonly deviceScaleFactor: number;
  readonly isMobile: boolean;
  readonly userAgent?: string;
}

const VIEWPORTS: readonly Viewport[] = [
  {
    key: 'desktop',
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    isMobile: false,
  },
  {
    key: 'mobile',
    // iPhone 14 Pro viewport (393x852 CSS px, DPR 3).
    width: 393,
    height: 852,
    deviceScaleFactor: 3,
    isMobile: true,
    userAgent: devices['iPhone 13 Pro']?.userAgent ?? undefined,
  },
];

interface RouteSpec {
  readonly path: string;
  readonly slug: string;
  readonly skipMobile?: boolean;
}

const ROUTES: readonly RouteSpec[] = [
  { path: '/login', slug: 'login' },
  { path: '/', slug: 'root' },
  { path: '/inicio', slug: 'inicio' },
  { path: '/clientes', slug: 'clientes' },
  { path: '/productos', slug: 'productos' },
  { path: '/vendedor', slug: 'vendedor' },
  { path: '/pedidos', slug: 'pedidos' },
  { path: '/backorder', slug: 'backorder' },
  { path: '/lista-de-espera', slug: 'lista-de-espera' },
  { path: '/reparto', slug: 'reparto' },
  { path: '/stock-asignado', slug: 'stock-asignado' },
  { path: '/planner', slug: 'planner' },
  { path: '/buyer', slug: 'buyer' },
  { path: '/forecast', slug: 'forecast' },
  { path: '/targets', slug: 'targets' },
  { path: '/seguimiento', slug: 'seguimiento' },
  { path: '/notifications', slug: 'notifications' },
  { path: '/admin', slug: 'admin' },
  { path: '/usuarios', slug: 'usuarios' },
  { path: '/permisos', slug: 'permisos' },
  { path: '/mapa', slug: 'mapa' },
];

/**
 * Crea un usuario sintético en el Firebase Auth Emulator y le setea
 * custom claims role=admin. NO guarda secrets en disco: devuelve la
 * password generada in-memory solamente.
 */
async function createSyntheticUser(): Promise<{
  email: string;
  password: string;
  localId: string;
}> {
  const ts = Date.now();
  const email = `${EMAIL_PREFIX}+${ts}@test.local`;
  // randomBytes crypto-grade; el emulator ignora cualquier cosa, pero
  // CodeQL (js/insecure-randomness) exige RNG seguro para passwords aunque
  // sean sintéticos y nunca persistan.
  const { randomBytes } = await import('node:crypto');
  const password = process.env.PLAYWRIGHT_PASSWORD ?? `r24-p5h-pass-${ts}-${randomBytes(6).toString('hex')}`;

  const signUpRes = await fetch(
    `http://${EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
  );
  if (!signUpRes.ok) {
    throw new Error(
      `[capture] emulator signUp HTTP ${signUpRes.status}: ${await signUpRes.text()}`,
    );
  }
  const signUp = (await signUpRes.json()) as { localId: string };

  const claimsRes = await fetch(
    `http://${EMULATOR}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:update`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner',
      },
      body: JSON.stringify({
        localId: signUp.localId,
        customAttributes: JSON.stringify({ role: 'admin', vendorKey: null }),
      }),
    },
  );
  if (!claimsRes.ok) {
    throw new Error(
      `[capture] emulator setCustomClaims HTTP ${claimsRes.status}: ${await claimsRes.text()}`,
    );
  }

  return { email, password, localId: signUp.localId };
}

async function loginAs(page: Page, email: string, password: string): Promise<void> {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
  // Selectors tolerantes: testid > role > placeholder.
  const emailInput = page.getByTestId('login-email').or(
    page.getByRole('textbox', { name: /email|correo/i }),
  );
  const passwordInput = page.getByTestId('login-password').or(
    page.getByRole('textbox', { name: /password|contrase/i }),
  );
  const submitBtn = page.getByTestId('login-submit').or(
    page.getByRole('button', { name: /ingresar|iniciar|login/i }),
  );
  await emailInput.first().fill(email);
  await passwordInput.first().fill(password);
  await submitBtn.first().click();
  await page.waitForURL(/\/inicio/, { timeout: 15_000 });
}

async function health(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'GET' });
    return res.ok || res.status === 401 || res.status === 404;
  } catch {
    return false;
  }
}

async function captureRoute(
  browser: Browser,
  viewport: Viewport,
  user: { email: string; password: string },
  route: RouteSpec,
): Promise<{ status: 'ok' | 'skipped' | 'failed'; reason?: string; file?: string }> {
  if (route.skipMobile && viewport.key === 'mobile') {
    return { status: 'skipped', reason: 'skipMobile=true' };
  }

  const ctx = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.deviceScaleFactor,
    isMobile: viewport.isMobile,
    userAgent: viewport.userAgent,
    reducedMotion: 'reduce',
  });

  // Mock Date.now() y Date constructor para determinismo.
  await ctx.addInitScript(
    ({ fixedNow }: { fixedNow: number }) => {
      const RealDate = Date;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (globalThis as any).Date = class extends RealDate {
        constructor(...args: unknown[]) {
          if (args.length === 0) {
            super(fixedNow);
          } else {
            // @ts-expect-error forward
            super(...args);
          }
        }
        static override now(): number {
          return fixedNow;
        }
      };
    },
    { fixedNow: FIXED_NOW_MS },
  );

  // CSS para desactivar animaciones por si reducedMotion no bastara.
  await ctx.addInitScript(() => {
    const style = document.createElement('style');
    style.textContent = `
      *, *::before, *::after {
        animation-duration: 0s !important;
        animation-delay: 0s !important;
        transition-duration: 0s !important;
        transition-delay: 0s !important;
        caret-color: transparent !important;
      }
    `;
    // Insert ASAP (idempotent safeguard; also inserts on DOMContentLoaded).
    const insert = () => document.head?.appendChild(style.cloneNode(true));
    if (document.head) insert();
    document.addEventListener('DOMContentLoaded', insert, { once: true });
  });

  const page = await ctx.newPage();
  const outFile = join(OUT_DIR, viewport.key, `${route.slug}.png`);

  try {
    if (route.path !== '/login') {
      await loginAs(page, user.email, user.password);
    }
    await page.goto(`${BASE_URL}${route.path}`, {
      waitUntil: 'networkidle',
      timeout: 20_000,
    });
    // Scroll reset para determinismo.
    await page.evaluate(() => window.scrollTo(0, 0));
    // Pequeña gracia post-networkidle para que React hydrate.
    await page.waitForTimeout(250);

    await mkdir(join(OUT_DIR, viewport.key), { recursive: true });
    await page.screenshot({
      path: outFile,
      fullPage: true,
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
    });
    // eslint-disable-next-line no-console
    console.log(
      `[capture] ok ${viewport.key} ${route.path.padEnd(22)} -> ${outFile}`,
    );
    return { status: 'ok', file: outFile };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // eslint-disable-next-line no-console
    console.warn(
      `[capture] FAIL ${viewport.key} ${route.path.padEnd(22)}: ${msg}`,
    );
    return { status: 'failed', reason: msg };
  } finally {
    await ctx.close();
  }
}

async function main(): Promise<void> {
  // eslint-disable-next-line no-console
  console.log(`[capture] baseUrl=${BASE_URL} apiUrl=${API_URL} emulator=${EMULATOR}`);

  const webOK = await health(`${BASE_URL}/`);
  const apiOK = await health(`${API_URL}/health`);
  const emulatorOK = await health(`http://${EMULATOR}/`);
  if (!webOK || !apiOK || !emulatorOK) {
    // eslint-disable-next-line no-console
    console.error(
      `[capture] precondiciones no cumplidas: web=${webOK} api=${apiOK} emulator=${emulatorOK}. Levantar con \`pnpm staging:local\`.`,
    );
    process.exit(2);
  }

  const user = await createSyntheticUser();
  // eslint-disable-next-line no-console
  console.log(`[capture] user sintético creado (${user.email})`);

  const browser = await chromium.launch({ headless: true });
  const summary: Array<{
    viewport: string;
    path: string;
    status: string;
    reason?: string;
  }> = [];

  try {
    for (const vp of VIEWPORTS) {
      for (const r of ROUTES) {
        const res = await captureRoute(browser, vp, user, r);
        summary.push({
          viewport: vp.key,
          path: r.path,
          status: res.status,
          reason: res.reason,
        });
      }
    }
  } finally {
    await browser.close();
  }

  const ok = summary.filter((s) => s.status === 'ok').length;
  const skipped = summary.filter((s) => s.status === 'skipped').length;
  const failed = summary.filter((s) => s.status === 'failed').length;
  // eslint-disable-next-line no-console
  console.log(
    `[capture] resumen: ok=${ok} skipped=${skipped} failed=${failed} total=${summary.length}`,
  );
  if (failed > 0) {
    // eslint-disable-next-line no-console
    console.error('[capture] rutas fallidas:');
    for (const s of summary.filter((x) => x.status === 'failed')) {
      // eslint-disable-next-line no-console
      console.error(`  - ${s.viewport} ${s.path}: ${s.reason}`);
    }
    process.exit(1);
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[capture] crash:', err);
  process.exit(3);
});
