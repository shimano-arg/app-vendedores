// @ts-check
import { defineConfig, devices } from '@playwright/test';

/**
 * Columna Depósito del Planner, en local: sirve la app desde esta carpeta, usa
 * el emulador de Firestore y corta todo pedido a producción. La configuración
 * general (playwright.config.js) apunta a producción: no sirve para esto.
 *
 * npm i --no-save @playwright/test
 * npx firebase-tools@14.27.0 emulators:exec --project demo-ci --only firestore \
 *   "npx playwright test -c playwright.deposito.config.js"
 */
export default defineConfig({
  testDir: './tests/e2e/deposito',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: 'list',
  // bypassCSP: la política de la página, con razón, no deja conectarse al emulador.
  use: { headless: true, bypassCSP: true, serviceWorkers: 'block', trace: 'off', channel: 'msedge' },
  outputDir: 'tests/e2e/evidencia/_output',
  projects: [
    { name: 'escritorio', use: { ...devices['Desktop Edge'], viewport: { width: 1440, height: 900 } } },
    {
      name: 'celular',
      use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    },
  ],
});
