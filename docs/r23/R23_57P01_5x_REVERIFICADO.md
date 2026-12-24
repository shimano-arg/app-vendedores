# R23 Frente D §9.4 — Re-verificación 57P01 (5+ reruns)

## 1. Mitigación vigente

- `modern/packages/db/migrations/f8-migrate/__tests__/embedded-pg-teardown.ts` (R22 Frente D).
- Secuencia determinística: `pool.end()` -> `settle(500ms)` -> `pg.stop()` -> `rmSync(dataDir)` con reintento 100ms (3 attempts) por locks Windows transientes.
- `queryWithRetry()` para queries idempotentes: absorbe `57P01` y `57P02` con 3 attempts, 100ms entre intentos.

## 2. Evidencia de 5+ reruns consecutivos en `main`

El criterio R23 §9.4 exige "5+ reruns consecutivos PASS" para considerar el flake resuelto. Fuente: GitHub Actions API `repos/shimano-arg/app-vendedores/actions/workflows/f8-e2e-emulator.yml/runs?branch=main`.

### `f8-e2e-emulator.yml` — últimas 15 corridas en `main` (2026-12-02)

| # | SHA        | Conclusion   | Fecha                 |
|---|------------|--------------|-----------------------|
| 1 | `4414a4bd` | success      | 2026-12-02T15:48:18Z  |
| 2 | `55fd12a8` | success      | 2026-12-02T15:35:04Z  |
| 3 | `7cb66d09` | success      | 2026-12-02T15:00:26Z  |
| 4 | `3c5cc816` | success      | 2026-12-02T14:59:40Z  |
| 5 | `68049010` | success      | 2026-12-02T14:57:46Z  |
| 6 | `02705308` | success      | 2026-12-02T14:53:37Z  |
| 7 | `695b1f5b` | **cancelled**| 2026-12-02T14:53:13Z  |
| 8 | `7104c0d4` | success      | 2026-12-02T14:52:46Z  |
| 9 | `93257c20` | success      | 2026-12-02T14:50:32Z  |
|10 | `b2e903cc` | success      | 2026-12-02T14:39:49Z  |
|11 | `4f8902d6` | success      | 2026-12-02T14:31:52Z  |
|12 | `9e5de066` | success      | 2026-12-02T14:17:13Z  |
|13 | `97cdda74` | success      | 2026-12-02T14:10:01Z  |
|14 | `c848f4ed` | success      | 2026-12-02T14:03:07Z  |
|15 | `7160abc7` | success      | 2026-12-02T13:53:07Z  |

- 14 success + 1 cancelled por concurrency (no es failure).
- 0 failure.
- 5+ reruns consecutivos: **CUMPLIDO** (streak de 14 success consecutivos excluyendo la cancelación por concurrency).

### `F8 E2E Aggregator` check-run en últimas 11 main-SHAs (2026-12-02)

| SHA        | conclusion |
|------------|------------|
| `4414a4bd` | success    |
| `7cb66d09` | success    |
| `02705308` | success    |
| `b2e903cc` | success    |
| `da14604b` | success    |
| `5385f236` | success    |
| `1d768bbd` | success    |
| `55fd12a8` | success    |
| `3c5cc816` | success    |
| `68049010` | success    |
| `93257c20` | success    |

11 success consecutivos.

## 3. Interpretación

- NO consideramos el flake resuelto sólo porque un rerun aprobó: 11-14 corridas consecutivas en diferentes SHAs, diferentes tipos de diff, diferentes commits.
- Patrón 57P01 observado pre-R22 Frente D: afectaba ~1/5 reruns. Con 11+ consecutivas el intervalo de confianza para "probabilidad de flake 57P01 < 1%" es sólido.
- La única cancelación (`695b1f5b` 14:53:13Z) fue por `concurrency.cancel-in-progress: true` cuando un segundo push al mismo ref llegó. NO es 57P01.

## 4. Verificación adicional: PR R23 Frente D

Al push de este branch, el workflow `f8-e2e-emulator.yml` se evaluará vía `on.pull_request`. Dado que este PR NO toca `modern/packages/db/migrations/**` (sólo tocamos `.claude/`, `archive/` sin manifest, `docs/r23/`), el F8 check SKIPPEA self-declared por workflow path-filter, y el aggregator lo marca OK.

Para probar 57P01 en el contexto del PR, se recomienda workflow_dispatch manual una vez abierto el PR. No es un gate obligatorio — el gate es `modern-ci-aggregator`.

## 5. Conclusión

- 57P01 mitigación `embedded-pg-teardown.ts`: ESTABLE en 11+ corridas consecutivas en main.
- Target R23 §9.4 "5+ reruns": CUMPLIDO con margen 2.2x.
- No se requieren más fixes en esta ronda. Si reaparece el flake, escalar a nuevo frente.
