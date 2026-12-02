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
  // R21 Frente A: testDir es `./` (root web) para cubrir `./e2e/*` (R17-R20)
  // y `./__tests__/e2e/*` (R21, ubicacion mandatoria por §4). Playwright
  // seguira respetando testIgnore/testMatch por proyecto.
  testDir: '.',
  testIgnore: ['node_modules/**', '.next/**', '__tests__/**/*.test.{ts,tsx}'],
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
      testMatch: /e2e\/.*\.spec\.ts$/,
      testIgnore: /smoke-20-modulos\.spec\.ts$/,
    },
    /**
     * R21 Frente A — proyecto `e2e-r21-paridad`.
     *
     * Dedicado a `__tests__/e2e/paridad-operaciones.spec.ts` y
     * `__tests__/e2e/usuarios-permisos.spec.ts`. Mismos fixtures stub que
     * `e2e-stub-auth`: requiere la API Hono arriba (:8787); si no lo
     * esta, `apiSkipIfDown` marca las suites como skipped (no FP).
     */
    {
      name: 'e2e-r21-paridad',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /__tests__\/e2e\/.*\.spec\.ts$/,
    },
    {
      name: 'mobile-android',
      use: { ...devices['Pixel 5'] },
      testMatch: /e2e\/(navigation|smoke)\.spec\.ts$/,
    },
    {
      name: 'mobile-ios',
      use: {
        ...devices['iPhone SE'],
        browserName: 'chromium',
      },
      testMatch: /e2e\/(navigation|smoke)\.spec\.ts$/,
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
