import { defineConfig } from 'vitest/config';

/**
 * R13 §8 (2026-11-30): config vitest anchor para packages/db.
 *
 * Sin este archivo vitest walks upward y recoge el vitest.config.js del
 * legacy monorepo root, que requiere la dep `vitest` del root (no
 * instalada en modern/). Resultado: `ERR_MODULE_NOT_FOUND: Cannot find
 * package 'vitest' imported from <root>/vitest.config.js`.
 *
 * Esta config es un no-op funcional: packages/db no tiene tests hoy
 * (package.json: `vitest run --passWithNoTests`), pero el anchor evita
 * el upward walk.
 */
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['__tests__/**/*.test.ts'],
    // Si en el futuro se agregan tests integracion con PG, moverlos a
    // __tests__/integration/ y requerir REQUIRE_PG=1 (patron de
    // tests/functions/auth-secrets-emulator.test.js legacy).
    passWithNoTests: true,
  },
});
