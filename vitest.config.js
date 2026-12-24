// v1254 (2026-10-13): config vitest root para excluir apps/* del scan.
// Cada app hermana (apps/app-reclamos/) tiene su propio vitest config con
// deps y setup propios. El CI de app-vendedores NO debe correr esos tests.
// v1435 (2026-10-23): sumado .claude/worktrees/** porque los worktrees de
// agentes paralelos vivian dentro del root y vitest root los recogia por
// error (tests contra snapshots de ramas en curso -> ruido / falsos fallos).
// 2026-11-26: sumado frontend-new/** por ADR-004 — el frontend nuevo tiene
// su propio vitest.config.ts + jsdom environment propio. No mezclar.
// 2026-11-30 (AUD-03): sumado tmp-*/** para excluir staging/scratch folders
// locales (ej. tmp-hosting-staging/). vitest resolvia 263+ tests dentro de
// ese espejo y hacia fallar el pre-push hook, forzando SKIP_PREPUSH=1.
// La exclusion es prefix-based para cubrir cualquier tmp-<slug>/ futuro.
// 2026-11-30 (R11 §10): sumado modern/** — scaffold Next.js + Hono con su
// propio pnpm workspace y vitest config. No lo ejecuta el vitest root del
// repo; vive bajo `pnpm -r run test` desde modern/.
// 2026-12-02 (R22 Frente F §4): sumado archive/** — carpeta donde
// backend-new/ + frontend-new/ fueron archivadas preservando Git. Contiene
// tests legacy que no deben correr con el vitest root ni con el root tsconfig.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      'apps/**',
      'functions/node_modules/**',
      '.claude/worktrees/**',
      'frontend-new/**',
      'tmp-*/**',
      'modern/**',
      'archive/**',
    ],
  },
});
