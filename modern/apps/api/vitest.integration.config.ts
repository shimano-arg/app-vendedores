import { defineConfig } from 'vitest/config';

/**
 * Config vitest para tests de integracion Hono+PG (R14 §7).
 *
 * Diferencias vs vitest.config.ts:
 *   - include scoped a `__integration__/` (no mezclar con unit tests).
 *   - testTimeout mas generoso (DB real + pool TCP vs in-memory fixtures).
 *   - No corre por default en `pnpm test` del workspace; solo en CI con PG.
 */
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['__integration__/**/*.integration.test.ts'],
    testTimeout: 15_000,
    hookTimeout: 20_000,
  },
});
