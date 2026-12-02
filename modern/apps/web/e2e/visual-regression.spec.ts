/**
 * R24 P5.H — Visual regression spec (paridad visual modern App Shell).
 *
 * Objetivo:
 *   Para cada ruta del modern App Shell (21 en total), tomar un snapshot
 *   con `expect(page).toHaveScreenshot(...)` y comparar contra un baseline
 *   versionado. Si no existe baseline, Playwright lo crea en la primera
 *   corrida (modo --update-snapshots).
 *
 * Proyectos:
 *   Este spec se corre en los proyectos `visual-desktop` y `visual-mobile`
 *   declarados en `playwright.config.ts`. En cada proyecto cambia el
 *   `viewport` (device Playwright).
 *
 * Tolerancia:
 *   - `maxDiffPixels: 150` por tile (razonable para antialiasing + fonts).
 *   - `threshold: 0.2` (0..1 color distance) por pixel.
 *   - `animations: 'disabled'`, `caret: 'hide'`, `scale: 'css'`.
 *
 * Soft assertions:
 *   Usamos `expect.soft(...)` para no abortar la suite al primer diff.
 *   El reporte lista todas las rutas con diff y Mariano decide la
 *   acción (actualizar baseline vs. abrir bug de paridad).
 *
 * Fixture de auth:
 *   Reutiliza la cookie `sv_token` stub (ver `fixtures.ts`). Si la ruta
 *   requiere flow real (login contra emulator), el spec cae al patrón de
 *   `smoke-20-modulos.spec.ts`. Acá priorizamos cobertura amplia visual
 *   con stub.
 *
 * Determinismo:
 *   Antes de cada goto:
 *     - Mockeamos `Date` a FIXED_NOW_MS.
 *     - Inyectamos CSS para `animation/transition-duration: 0`.
 *     - `waitForLoadState('networkidle')`.
 *
 * Ejecutar:
 *   # generar baseline (primera vez):
 *   pnpm --filter @shimano/web exec playwright test visual-regression \
 *     --project=visual-desktop --update-snapshots
 *
 *   # comparar:
 *   pnpm --filter @shimano/web exec playwright test visual-regression \
 *     --project=visual-desktop
 */

import { test, expect } from './fixtures';

const FIXED_NOW_ISO = '2026-12-02T00:00:00.000Z';
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO);

interface VisualRoute {
  readonly path: string;
  readonly slug: string;
  readonly /** si true, el spec corre solo con admin cookie stub */ requiresAdmin?: boolean;
}

const ROUTES: readonly VisualRoute[] = [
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
  { path: '/admin', slug: 'admin', requiresAdmin: true },
  { path: '/usuarios', slug: 'usuarios', requiresAdmin: true },
  { path: '/permisos', slug: 'permisos', requiresAdmin: true },
  { path: '/mapa', slug: 'mapa' },
];

/**
 * Setup determinístico pre-navegación. Inyecta el mock de Date y el CSS
 * reset de animaciones en el browser context.
 */
test.beforeEach(async ({ context }) => {
  await context.addInitScript(
    ({ fixedNow }: { fixedNow: number }) => {
      // Mock determinístico de `Date`: cero-arg devuelve `fixedNow`,
      // resto reenvía al constructor real. Técnica Proxy para
      // preservar la call signature (): string cuando se usa como
      // función (sin `new`).
      const RealDate = Date;
      const DateProxy = new Proxy(RealDate, {
        construct(_target, args: unknown[]) {
          if (args.length === 0) return new RealDate(fixedNow);
          // @ts-expect-error forward arbitrary args
          return new RealDate(...args);
        },
        apply() {
          return new RealDate(fixedNow).toString();
        },
      });
      DateProxy.now = () => fixedNow;
      (globalThis as unknown as { Date: DateConstructor }).Date =
        DateProxy as unknown as DateConstructor;
    },
    { fixedNow: FIXED_NOW_MS },
  );

  await context.addInitScript(() => {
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
    const insert = () => document.head?.appendChild(style.cloneNode(true));
    if (document.head) insert();
    document.addEventListener('DOMContentLoaded', insert, { once: true });
  });
});

// Opt-in: solo corre si VISUAL_REGRESSION=1. En CI default se skipea el spec
// completo porque todavía no hay baselines versionados (se generan localmente
// con `pnpm --filter @shimano/web exec playwright test visual-regression
// --update-snapshots`). Sin este gate, cada CI run falla por "snapshot doesn't
// exist" en soft asserts y rompe el aggregator.
test.describe('R24 P5.H — Visual regression modern App Shell', () => {
  test.skip(
    process.env.VISUAL_REGRESSION !== '1',
    'opt-in: setear VISUAL_REGRESSION=1 para activar. Falta baseline versionado.',
  );

  for (const r of ROUTES) {
    test(`[visual] ${r.path}`, async ({ adminContext }) => {
      // adminContext ya trae cookie sv_token con role=admin → cubre
      // también las rutas requiresAdmin.
      const page = await adminContext.newPage();
      try {
        await page.goto(r.path, { waitUntil: 'networkidle', timeout: 20_000 });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(250);

        // Soft assertion: si hay diff, reporta pero no aborta.
        await expect.soft(page).toHaveScreenshot(`${r.slug}.png`, {
          fullPage: true,
          animations: 'disabled',
          caret: 'hide',
          scale: 'css',
          maxDiffPixels: 150,
          threshold: 0.2,
        });
      } finally {
        await page.close();
      }
    });
  }
});
