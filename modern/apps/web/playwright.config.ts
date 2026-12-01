import { defineConfig, devices } from '@playwright/test';

/**
 * Config Playwright E2E — R17 Frente E + R18 §12/§14.
 *
 *  - workers=1 (orderly). Fixtures Hono singleton no son thread-safe.
 *  - timeout=30s por test.
 *  - HTML report sanitizado en playwright-report/.
 *
 *  Projects:
 *    * `e2e-stub-auth` — default, JWT HS256 stub (12 specs).
 *    * `mobile-android` — Pixel 5 viewport (R18 §14).
 *    * `mobile-ios`     — iPhone SE viewport Chromium emulado.
 *                        No implica paridad Safari real (R18 §14).
 *    * `e2e-prod-auth`  — placeholder vacío R18 §12. La suite real con
 *                        firebase-admin se habilita cuando exista harness.
 *
 *  Antes del run levantar:
 *    pnpm --filter @shimano/api dev   # hono :8787
 *    pnpm --filter @shimano/web dev   # next :3000
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  retries: 0,
  workers: 1,
  fullyParallel: false,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
  ],
  use: {
    baseURL: 'http://localhost:3000',
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'e2e-stub-auth',
      use: { ...devices['Desktop Chrome'] },
      testIgnore: /smoke-20-modulos\.spec\.ts$/,
    },
    {
      name: 'mobile-android',
      use: { ...devices['Pixel 5'] },
      testMatch: /navigation\.spec\.ts|smoke\.spec\.ts/,
    },
    {
      name: 'mobile-ios',
      use: {
        ...devices['iPhone SE'],
        browserName: 'chromium',
      },
      testMatch: /navigation\.spec\.ts|smoke\.spec\.ts/,
    },
    {
      name: 'e2e-prod-auth',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /__disabled__/,
    },
    /**
     * R20 Frente A — proyecto `e2e-live`.
     *
     * Dedicado a `smoke-20-modulos.spec.ts`: requiere staging local
     * completo (Postgres + API Hono + Next.js + Firebase Auth Emulator)
     * ya corriendo via `pnpm staging:local`.
     *
     * No mezcla con `e2e-stub-auth` para evitar interferencias de cookie
     * stub con el flow real de Firebase Auth.
     */
    {
      name: 'e2e-live',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: 'http://localhost:3000',
      },
      testMatch: /smoke-20-modulos\.spec\.ts$/,
    },
  ],
});
