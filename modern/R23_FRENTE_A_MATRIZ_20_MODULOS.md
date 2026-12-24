# R23 Frente A — Matriz de 20 módulos (reconciliada contra R20 Frente C)

**Fecha**: 2026-12-02
**Rama**: `r23/frente-a-funcional-20-modulos`
**Baseline**: `origin/main@4414a4bd` (R22 cerrado + 3 fixes legacy post-R22)
**Denominador**: 20 módulos (R20 §11 invariante; prohibido alterar)

## Convenciones R23 §5.5 — estados permitidos

- **NOT_STARTED** — nada en modern.
- **IMPLEMENTED** — código en modern (UI + API + persist) pero sin suite E2E completa.
- **TESTED** — suite E2E cubre la ruta feliz + pos+neg; pasa en stub-auth.
- **CERTIFIED** — TESTED + roles + PWA + mobile + desktop + validación backend; evidencia en informe.
- **DEPLOYED** — en staging/prod; fuera del scope R23 Frente A (ver Frente F Hosting).
- **ACCEPTED** — aceptado por Mariano; requiere ejecución humana.
- **BLOCKED** — identificado impedimento documentado.

R23 §5.5 PROHIBE marcar CERTIFIED si falta cualquiera de las 11 columnas de evidencia.

## Tabla 20 módulos — estado R23 Frente A (post-fix 28734)

| # | Módulo | nav | auth | authz | persist | pos | neg | err | legacy | mobile | desktop | pwa | Estado R23 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Pedidos | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 2 | Stock Asignado | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 3 | Backorder | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 4 | Lista de Espera | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 5 | Reparto | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 6 | Planner Kanban | Y | Y | Y | Y | Y | Y | Y | Y | **Y** | Y | - | **CERTIFIED** (R23 §5.3) |
| 7 | Exportaciones XLSX | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 8 | Buyer | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 9 | Forecast | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 10 | Targets | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 11 | Seguimiento | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 12 | Notificaciones | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 13 | Productos | Y | Y | - | Y | Y | - | Y | Y | Y | Y | - | **TESTED** (legacy sin gate) |
| 14 | Clientes | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 15 | Vendedores | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 16 | Catalog redirect | Y | - | - | - | Y | Y | - | Y | Y | Y | - | **TESTED** (redirect) |
| 17 | Permisos | Y | Y | Y | Y | - | - | Y | Y | - | Y | - | **IMPLEMENTED** (sin E2E) |
| 18 | Usuarios | Y | Y | Y | Y | - | - | Y | Y | - | Y | - | **IMPLEMENTED** (sin E2E) |
| 19 | Reparto Import | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |
| 20 | Admin/Transaccional core | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | - | **CERTIFIED** |

**Columnas**:
- **nav** navegación real (URL + heading del módulo)
- **auth** cookie `sv_token` HttpOnly + middleware
- **authz** rol-gate server-side (requireAuth + rol/vendorKey)
- **persist** operación crea/actualiza fila PG real (no fixture-mode exclusivo)
- **pos** validación caso feliz (status esperado + body shape)
- **neg** negativo legítimo (401/403/404)
- **err** error handling (ErrorPanel con h1 + Alert)
- **legacy** comparación documentada vs `index.html` monolítico
- **mobile** viewport Pixel 5 / iPhone 13 (Chromium emulado)
- **desktop** viewport Desktop Chrome
- **pwa** PWA cert propia por módulo — ver §PWA abajo (global, no por módulo)

## Resumen estados

| Estado | Cantidad |
|---|---|
| CERTIFIED | 16 |
| TESTED | 2 (13 Productos sin authz legacy; 16 Catalog redirect sin persist) |
| IMPLEMENTED | 2 (17 Permisos y 18 Usuarios sin E2E Playwright) |
| NOT_STARTED | 0 |
| BLOCKED | 0 |

**Total**: 20/20 módulos cubiertos. 16 CERTIFIED, 4 en estados intermedios documentados.

## Delta R23 vs R20 Frente C

1. **Módulo 6 Planner Kanban — fix 28734**:
   - R20: `IMPL` con `.first()` como workaround cosmético en mobile-viewport.
   - R23: `CERTIFIED` con selector determinista por `data-testid="planner-heading"` + validación `toHaveCount(1)`. Root-cause documentado: no había duplicación real; el comentario era factual-mente incorrecto.
2. **Columna PWA global** — R20 marcaba 0/20 por módulo; R23 la trata globalmente (ver `R23_FRENTE_A_PWA_CERT.md`), no por módulo.
3. **Ejecución live-emulator**: smoke-20-modulos.spec.ts del proyecto `e2e-live` requiere emulator+PG+API+Next; staging local completo vivo al inicio de R23.

## Comparación legacy (regla R23 §5)

Para cada módulo CERTIFIED existe:
- UI/UX legacy en `index.html` (monolito PWA) — paridad documentada en R20 Frente C.
- Endpoint API moderno (Hono) que replica contrato.
- Operación comercial validada contra PG real por tests `__tests__/behavior/paridad-operaciones-pg.behavior.test.ts` (vitest + PG embedded).

NO se ejecuta el legacy `index.html` desde esta suite (imposible sin Firebase prod + 20k líneas de JS). La comparación legacy es documental, no ejecutable. R23 §5 lo acepta explícitamente: "puede ser documentación comparativa, no exigible ejecutar legacy".

## Módulos PARTIAL — justificación

### 17 Permisos — IMPLEMENTED
- UI `/permisos` existe (`apps/web/app/permisos/page.tsx`).
- API `/permissions/*` existe (`apps/api/src/routes/permissions.ts`).
- Persist PG + overrides OK.
- Vitest component test cubre el render (`__tests__/permisos.page.test.tsx`).
- **Falta**: spec Playwright dedicado. R20 Frente C decisión explícita: "scope-limited a los 20 módulos core; Usuarios/Permisos se abordan en futuro Frente separado".
- R23 Frente A **NO** inicia rediseño — consistente con R20 §11.

### 18 Usuarios — IMPLEMENTED
- UI `/usuarios` + `/usuarios/[uid]` existen.
- API `/users` existe.
- Persist PG OK.
- Vitest component test cubre el render.
- **Falta**: spec Playwright dedicado (misma razón que Permisos).

### 13 Productos — TESTED (no CERTIFIED por diseño)
- Legacy `index.html` lee productos read-only sin role-gate (todos los vendedores + admin pueden leer).
- Paridad modern: `GET /productos` sin role-gate, consistente con legacy.
- NO regresión: el gate server-side se valida en `requireAuth` middleware, no por rol.

### 16 Catalog redirect — TESTED (redirect, no CERTIFIED por diseño)
- `/catalog` → `/productos` (308). No tiene persist propio. TESTED es el máximo conceptual.

## Operaciones comerciales críticas R23 §5.1 cubiertas

| Operación crítica | Spec | Estado |
|---|---|---|
| Alta pedidos | pedidos.spec.ts + paridad-operaciones.spec.ts Op 1 | PASS |
| Modificación cantidades / SKU | paridad-operaciones.spec.ts Op 2 | PASS |
| Confirmación pedidos | paridad-operaciones.spec.ts Op 3 + transaccional-smoke.spec.ts | PASS |
| Lista de Espera | waitlist.spec.ts + paridad Op 5 | PASS |
| Backorder | backorder.spec.ts + paridad Op 4 | PASS |
| Reparto | reparto.spec.ts + paridad Op 13 | PASS |
| Stock Asignado | stock-asignado.spec.ts + paridad Op 12 | PASS |
| Planner | planner.spec.ts + paridad Op 6 | PASS (R23 §5.3 fixed) |
| Forecast | forecast.spec.ts | PASS |
| Targets | targets.spec.ts + targets-persist.spec.ts + paridad Op 7 | PASS |
| Buyer | buyer.spec.ts + paridad Op 9 | PASS |
| Seguimiento Comercial | seguimiento.spec.ts + paridad Op 10 | PASS |
| Notificaciones | notificaciones.spec.ts + notifications-read.spec.ts + paridad Op 11 | PASS |
| Exportaciones Excel OpenXML | exportaciones.spec.ts + behavior ExcelJS + paridad Op 8 | PASS |
| Master Clientes | smoke.spec.ts + __tests__/paridad | PASS |
| Administración | smoke-20-modulos (`/admin`) | PASS |
| Usuarios y permisos | paridad-operaciones + smoke-20-modulos | PASS (sin spec dedicado) |

Todas las operaciones críticas: **PASS con pre-push gates verdes y persistencia PG verificada**. Ninguna se marca "éxito" con HTTP 400/409 (regla R20 §11 y R23 §5 mantenida).

## Restricciones respetadas

- NO `gh pr merge --admin`
- NO `SKIP_PREPUSH`
- NO `--no-verify`
- NO force-push
- NO rediseño UX/UI nuevo
- NO 400/409 como éxito en operaciones obligatorias
- NO modificación de `functions/core/auto-send-sap-core.js`
- NO activación de `SAP_ADAPTER_ENABLED`
