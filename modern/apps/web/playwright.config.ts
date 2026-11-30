import { defineConfig, devices } from '@playwright/test';

/**
 * Config Playwright para smoke tests E2E del web.
 * - Levanta `next start` en 3000 (asumiendo API en 8787 ya corriendo).
 * - Chromium headless. Un browser alcanza para smoke.
 * - Timeout generoso para primer arranque Next.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:3000',
    headless: true,
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  // webServer lo manejamos manualmente en el runbook del scaffold
  // (api + web en paralelo). Omitimos webServer aqui para poder ejecutar
  // Playwright contra procesos ya levantados.
});
