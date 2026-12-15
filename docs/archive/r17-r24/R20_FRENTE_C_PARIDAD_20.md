# R20 Frente C — Paridad 20 modulos + XLSX REAL OpenXML

Fecha: 2026-12-01
Rama: `r20/frente-c-paridad-20`
Baseline: `origin/main@904278ab` (post R19)

## Resumen ejecutivo

R20 §11 rechazo las matrices V3/V4 de R18/R19 como "equivalencias" de modulos y endpoints. R20 Frente C entrega paridad **funcional verificable** sobre los 20 modulos core, con tres deltas duros frente a R19:

1. **XLSX REAL OpenXML.** El stub TSV `#XLSX-STUB\tv1\n` fue reemplazado por un Workbook binario generado con `exceljs`. Content-Type correcto, magic PK ZIP, carga valida con `Workbook.xlsx.load(buffer)`. numFmt `0.00` para columnas ARS (feedback QuilGym: nunca abreviar montos).
2. **Planner drag-drop desde navegador.** UI cliente React con `draggable=true`; el drop persiste via PUT `/planner/positions` (overlay por-usuario); E2E Playwright `page.dragAndDrop(...)` + verify API.
3. **Prohibicion explicita de 400/409 como exito.** Todos los tests nuevos usan `expect(...).toBe(200|201)` sobre operaciones comerciales obligatorias (POST targets, POST notifications/:id/read, PUT planner/positions). Los NEGATIVO legitimos (vendor-scope violation) siguen asertando 403.

## Tabla 20 modulos (estado final)

| # | Modulo | Estado | Delta R20 |
|---|---|---|---|
| 1 | Pedidos | IMPL | heredado |
| 2 | Stock Asignado | IMPL | heredado |
| 3 | Backorder | IMPL | heredado |
| 4 | Waitlist | IMPL | heredado |
| 5 | Reparto | IMPL | heredado |
| 6 | Planner Kanban | **IMPL (R20)** | drag-drop + E2E + PG overlay |
| 7 | Exportaciones | **IMPL (R20)** | XLSX REAL OpenXML via exceljs |
| 8 | Buyer | IMPL | heredado |
| 9 | Forecast | IMPL | heredado |
| 10 | Targets | **IMPL (R20)** | E2E persist sin 400/409 |
| 11 | Seguimiento | IMPL | heredado |
| 12 | Notificaciones | **IMPL (R20)** | mark-as-read + banner UI |
| 13 | Productos | IMPL | heredado |
| 14 | Clientes | IMPL | heredado |
| 15 | Vendedor | IMPL | heredado |
| 16 | Catalog redirect | IMPL | heredado |
| 17 | Permisos | PARTIAL | sin Playwright spec |
| 18 | Usuarios | PARTIAL | sin Playwright spec |
| 19 | Reparto Import | IMPL | heredado |
| 20 | Transaccional core | IMPL | heredado |

Detalle completo en `modern/R20_MATRIZ_PARIDAD_V4.md`.

## Archivos modificados / creados

Backend:
- `modern/apps/api/src/exports/pedidos-xlsx.ts` (nuevo) — generador exceljs.
- `modern/apps/api/src/exports/stock-xlsx.ts` (nuevo) — idem para stock.
- `modern/apps/api/src/repositories/exports.repository.ts` — ruta xlsx hacia los generadores reales.
- `modern/apps/api/src/repositories/notifications.repository.ts` — nuevo `markAsRead`.
- `modern/apps/api/src/routes/exports.ts` — Buffer binario intacto en Response.
- `modern/apps/api/src/routes/notifications.ts` — POST `/notifications/:id/read`.

Frontend:
- `modern/apps/web/app/planner/DragDropBoard.tsx` (nuevo) — client component con drag-drop.
- `modern/apps/web/app/planner/page.tsx` — montaje condicional `?dnd=1`.
- `modern/apps/web/app/notifications/page.tsx` — banner unread + columna Read.
- `modern/apps/web/middleware.ts` — gate para `/planner` y `/exportaciones`.
- `modern/apps/web/e2e/fixtures.ts` — role incluye `reader`.

Tests nuevos (R20):
- `modern/apps/api/__tests__/behavior/exports-xlsx-openxml.behavior.test.ts` — 11 tests ExcelJS load/validate.
- `modern/apps/api/__tests__/behavior/notifications-read.behavior.test.ts` — 5 tests mark-as-read.
- `modern/apps/web/e2e/planner-drag-drop.spec.ts` — 2 scenarios + API verify.
- `modern/apps/web/e2e/targets-persist.spec.ts` — 4 scenarios sin 400/409.
- `modern/apps/web/e2e/roles-5.spec.ts` — 5 perfiles × 3 endpoints + negativos.
- `modern/apps/web/e2e/notifications-read.spec.ts` — 3 scenarios banner + mark.
- `modern/apps/web/e2e/mobile-viewport.spec.ts` — iPhone 13 + Pixel 5 + manifest.

Tests actualizados (R20 — migran a validacion OpenXML real):
- `modern/apps/api/__tests__/behavior/exports-xlsx.behavior.test.ts` — parser real.
- `modern/apps/api/__tests__/exports.repository.test.ts` — Buffer + ExcelJS load.
- `modern/apps/api/__tests__/exports.routes.test.ts` — magic bytes PK.

Docs:
- `modern/R20_MATRIZ_PARIDAD_V4.md` (nuevo).
- `R20_FRENTE_C_PARIDAD_20.md` (este archivo).

## Evidencia tests (pre-push gates)

```
pnpm --filter @shimano/api test       => 759 PASS / 4 skipped (sap-outbox real requiere PG)
pnpm --filter @shimano/web test       => 92 PASS
pnpm -r typecheck                     => PASS (shared, db, api, web, f8-migrate)
pnpm --filter @shimano/api lint       => 0 errors / 1 pre-existing warning
pnpm --filter @shimano/web lint       => 0 errors / 2 pre-existing warnings
```

Validaciones XLSX REAL OpenXML (output representativo de `exports-xlsx-openxml.behavior.test.ts`):
- Content-Type: `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`
- Magic bytes: `[0x50, 0x4b, 0x03, 0x04]` (PK\x03\x04 ZIP)
- `wb.getWorksheet('Pedidos')` definido; A1 = `'pedido_id'`
- Row count >= 2 cuando hay 2 seeds
- Precio cell: `typeof === 'number'`, `numFmt === '0.00'`, valor `toBeCloseTo(1234567.89, 2)`
- Fecha `created_at`: matchea `/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/`

## Restrictions R20 respetadas

- NO `gh pr merge --admin` (PR solicitado draft).
- NO `SKIP_PREPUSH`.
- NO force-push no autorizado.
- NO 400/409 como exito en operaciones obligatorias.
- NO rediseno UX/UI (todo el delta es funcional, sin tocar paletas ni layouts existentes).
- Playwright screenshots: la config ya setea `screenshot: 'only-on-failure'`; no se comitean binarios.

## Advertencias pendientes

- Permisos (#17) y Usuarios (#18) permanecen PARTIAL — no se agregaron Playwright specs por scope (R20 §11 "no iniciar rediseno").
- Suite `e2e-prod-auth` sigue placeholder (R18 §12): este PR no activa firebase-admin real.
- Mobile iOS sigue siendo Chromium-emulated (R18 §14); no Safari real.
- Service worker de la webapp modern sigue pendiente (PWA legacy sigue activo).

## PR target

- Rama: `r20/frente-c-paridad-20`
- Base: `main`
- Draft: si
- Title: `R20 Frente C — Matriz paridad 20 modulos + XLSX real OpenXML`
