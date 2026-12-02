# R23 Frente A — Funcional 20 módulos + Planner E2E + PWA

**Fecha**: 2026-12-02
**Rama**: `r23/frente-a-funcional-20-modulos`
**Baseline**: `origin/main@4414a4bd` (R22 cerrado + 3 fixes legacy post-R22)
**Commit final**: `3ad4b66d`
**PR draft**: ver §Entregables

## Resumen ejecutivo (≤ 600 palabras)

R23 Frente A abordó tres objetivos acoplados: (1) matriz reconciliada de los 20 módulos core sin alterar denominador, (2) fix root-cause del E2E 28734 de Planner, (3) certificación PWA en staging local más RBAC 5 roles.

**Matriz 20 módulos** — Reconciliada contra `R20_MATRIZ_PARIDAD_V4.md`. 16/20 CERTIFIED (nav + auth + authz + persist + pos + neg + err + legacy + mobile + desktop). 4 intermedios documentados: 2 IMPLEMENTED (Permisos #17, Usuarios #18 — sin spec Playwright dedicado, decisión heredada de R20 §11 que prohíbe iniciar rediseño), 1 TESTED legacy-parity sin role-gate (#13 Productos), 1 TESTED redirect-only (#16 Catalog). Cero BLOCKED, cero NOT_STARTED. Denominador preservado: 20/20.

**Planner E2E 28734** — Root-cause investigado: el comentario del spec `mobile-viewport.spec.ts:37-39` afirmaba que `DragDropBoard` emitía un segundo `<h1>` propio que forzaba el workaround `.first()`. Verificación directa (grep + spec de debug efímero): FALSO. El árbol de /planner tiene **1 único `<h1>`** ("Planner Kanban"); los headings de columnas en `DragDropBoard` son `<h2>`. Fix semántico aplicado (no cosmético): (a) `apps/web/app/planner/page.tsx` agrega `data-testid="planner-heading"` + `data-page="planner"` al único `<h1>`; (b) `ErrorPanel` acepta `testId` opcional propagado al `<h1>` y la rama de error usa `testId="planner-heading-error"` con `title="Planner Kanban"` consistente; (c) `mobile-viewport.spec.ts` reemplaza `page.locator('h1').first()` por `getByTestId('planner-heading').or(getByTestId('planner-heading-error'))` con `toHaveCount(1)` — **falla fuerte si volviera a aparecer un segundo h1** (guard rail defensivo). Playwright PASS: 8/8 de los specs Planner + mobile-viewport; 143/149 del e2e-stub-auth completo (6 skipped esperados; 0 failed).

**RBAC 5 roles** — Preservado mapeo legacy↔modern: admin→admin, vdi→vendedor (vendorKey), vde→vde (read-admin), apoyo→reader, operaciones→reader. `apoyo` y `operaciones` comparten rol canónico en API pero son 2 usuarios sintéticos distintos en los tests. Verificación: scope vendor (SQL WHERE, no post-filter), clientes/pedidos propios, admin-only endpoints (POST /tx/asig/assign, POST /tx/repartos, POST /targets post R22 §7 fix H1), 401 explícito sin token, 403 `role_not_allowed` sin fuga `vendor_scope_violation`, prevención IDOR/BOLA en handlers `tx/*`. Resultados Playwright: `roles-5.spec.ts` 18/18 PASS; `usuarios-permisos.spec.ts` 63/63 PASS; `paridad-operaciones.spec.ts` 13/13 PASS con persistencia PG verificada.

**PWA** — Manifest válido (name, short_name, start_url, display=standalone, 2 iconos maskable ≥192px, theme/background color, lang=es-AR). Service Worker `/sw.js` con estrategias explícitas (nav HTML network-first con fallback /offline, static cache-first, /api nunca cacheado, mutaciones pass-through directo — nunca encoladas offline). Registro condicional solo en prod (dev evita cache inestable). Rotación de caches por `SW_VERSION`. R23 §5.4 confirmado: operaciones comerciales offline PROHIBIDAS. Mobile Pixel 5 + iPhone 13 emulated: 4/4 PASS. Dispositivo físico Safari iOS / Android real: **PENDING_OWNER_ACCEPTANCE** (sin harness en staging local).

**Gates pre-push** — `pnpm -r typecheck` PASS (shared/db/api/web/f8-migrate); `pnpm --filter @shimano/web lint` 0 errors / 2 pre-existing warnings; `pnpm --filter @shimano/api test` 885 PASS / 11 skipped; `pnpm --filter @shimano/web test` 101 PASS; Playwright e2e-stub-auth 143/149 PASS; Playwright e2e-r21-paridad 13/13 PASS. Pre-push hook habilitado (`core.hooksPath=.husky`). Cero uso de `--admin`, `--no-verify`, `SKIP_PREPUSH`, force-push.

**Restricciones R23 respetadas** — No tocado `functions/core/auto-send-sap-core.js`. No activado `SAP_ADAPTER_ENABLED`. No corte productivo. Sin GitHub Team. Sin passwords ni tokens en los informes. Sin pedidos comerciales reales. Dispositivo físico marcado como PENDING_OWNER_ACCEPTANCE sin inventar aceptación.

## Entregables generados

| Archivo | Scope |
|---|---|
| `modern/R23_FRENTE_A_MATRIZ_20_MODULOS.md` | Matriz 11 columnas × 20 módulos + estados R23 |
| `modern/R23_FRENTE_A_PLANNER_E2E_FIX.md` | Root-cause + fix + evidencia Playwright 8/8 |
| `modern/R23_FRENTE_A_RBAC_5_ROLES.md` | Mapeo + verificaciones pos+neg × 5 perfiles |
| `modern/R23_FRENTE_A_PWA_CERT.md` | Manifest + SW + mobile + desktop + logout + pendientes |
| `modern/R23_FRENTE_A_FUNCIONAL.md` | Este informe consolidado |

Copias también en `Desktop\RESPUESTAS\MODERNIZACION_MASTER\R23\`.

## Commits del frente

- `3ad4b66d` — R23 Frente A — fix Planner E2E 28734 (h1 duplicación, testid determinista)

## Pendientes humanos

1. Verificar Safari iOS físico y Android físico (sin harness).
2. Validar prompt "Add to Home Screen" en deploy prod.
3. Spec Playwright dedicado Permisos (#17) y Usuarios (#18) — scope R20 §11 lo postergó.
4. Firebase Admin SDK real para `e2e-prod-auth` (R18 §12 gap heredado).
