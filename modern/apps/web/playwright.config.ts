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
    /**
     * R24 P5.H — proyectos `visual-desktop` y `visual-mobile`.
     *
     * Corren `visual-regression.spec.ts` con `toHaveScreenshot()` y
     * baselines versionados bajo `e2e/visual-regression.spec.ts-snapshots/`.
     *
     * Soft assertions (`expect.soft`) para no abortar al primer diff:
     * el HTML report lista todas las rutas con diferencia visual.
     *
     * Requiere web :3000 arriba. Si API no corre, varios módulos
     * mostrarán estado "sin datos" pero el shell sigue siendo auditable.
     */
    {
      name: 'visual-desktop',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
      },
      testMatch: /e2e\/visual-regression\.spec\.ts$/,
    },
    {
      name: 'visual-mobile',
      use: {
        // iPhone 14 Pro viewport (393×852 CSS px, DPR 3).
        viewport: { width: 393, height: 852 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        userAgent:
          devices['iPhone 13 Pro']?.userAgent ??
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
        browserName: 'chromium',
      },
      testMatch: /e2e\/visual-regression\.spec\.ts$/,
    },
  ],
});
