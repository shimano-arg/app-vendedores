# R18 Matriz de Paridad Funcional — V3

Fecha: 2026-12-01
Rama: `feat/r18-frente-d-frontend-e2e-20261201`
Baseline: `origin/main@9fd0dca8`

## Convenciones

- **PARITY_VERIFIED**: módulo tiene E2E completo + API test + diff legacy↔modern documentado en el spec.
- **PARTIAL**: existe el módulo pero falta E2E negativo o diff explícito.
- **STUB**: solo existe el schema/UI básico, sin reglas de negocio migradas.
- **MISSING**: no existe aún.

Los diffs legacy↔modern viven en los specs E2E (`modern/apps/web/e2e/*.spec.ts`,
bloque de JSDoc). Esta tabla sólo consolida el estado por módulo.

## Tabla

| # | Módulo | Rutas FE | Endpoints API | E2E spec | Diff documentado | Estado | PR integrator |
|---|---|---|---|---|---|---|---|
| 1 | Pedidos | `/pedidos`, `/pedidos/[id]`, `/pedidos/nuevo`, **`/pedidos/[id]/editar`** (R18 §11) | `/tx/pedidos` CRUD + **`/tx/pedidos/:id/lines`** POST/PATCH/DELETE (R18 §11) | `pedidos.spec.ts` | Sí (idempotency + scoping) | PARITY_VERIFIED | #1534 base, R18 PR# D |
| 2 | Stock Asignado | `/stock-asignado` | `/tx/asig/*` | `stock-asignado.spec.ts` | Sí (I9 admin-only) | PARITY_VERIFIED | #1534, #1538 |
| 3 | Backorder | `/backorder` | `/tx/pedidos/:id/confirm` (split in-memory) | `backorder.spec.ts` | Sí (schema/splits) | PARITY_VERIFIED | #1534 |
| 4 | Waitlist | `/lista-de-espera` | `/tx/waitlists` | `waitlist.spec.ts` | Sí (I3 no reserva stock) | PARITY_VERIFIED | #1534 |
| 5 | Reparto | `/reparto` | `/tx/repartos` | `reparto.spec.ts` | Sí (dep 12 tránsito) | PARITY_VERIFIED | #1534 |
| 6 | Planner | **`/planner`** (R18 §11) | `/planner`, `/planner/list` | `planner.spec.ts` | Sí (drag/drop no persist) | PARITY_VERIFIED | #1535, R18 PR# D |
| 7 | Exportaciones | **`/exportaciones`** (R18 §11) | `/exports/pedidos`, `/exports/stock` | `exportaciones.spec.ts` | Sí (CSV/XLSX co-exist) | PARITY_VERIFIED | #1535, R18 PR# D |
| 8 | Buyer | `/buyer/[cardCode]`, **`/clientes/[id]/buyer`** (R18 §11) | `/buyer/:cardCode` | `buyer.spec.ts` | Sí (nested path + legacy compat) | PARITY_VERIFIED | #1532, R18 PR# D |
| 9 | Forecast | `/forecast`, `/forecast/[slug]` | `/forecast`, `/forecast/runs` | `forecast.spec.ts` | Sí (is_current UNIQUE) | PARITY_VERIFIED | #1532 |
| 10 | Targets | `/targets`, `/targets/[vendedorId]` | `/targets`, `/targets/:id/altas` | `targets.spec.ts` | Sí (target_altas_items PR-025) | PARITY_VERIFIED | #1532 |
| 11 | Seguimiento | `/seguimiento` | `/seguimiento/visits`, `/seguimiento/tasks` | `seguimiento.spec.ts` | Sí (anti-spoof ownerUid) | PARITY_VERIFIED | #1530 |
| 12 | Notificaciones | `/notifications` | `/notifications` | `notificaciones.spec.ts` | Sí (idempotency race) | PARITY_VERIFIED | #1530 |
| — | Catalog (dedup) | **`/catalog` → `/productos` 308** (R18 §11) | `/catalog/*` legacy, canonical `/productos/*` | — (redirect test en navigation.spec.ts) | — | PARITY_VERIFIED | R18 PR# D |

## Rutas nuevas R18 §11 (resumen)

- `app/planner/page.tsx` — Kanban buckets.
- `app/exportaciones/page.tsx` — Form CSV/XLSX.
- `app/clientes/[id]/buyer/page.tsx` — Buyer nested under cliente.
- `app/pedidos/[id]/editar/page.tsx` — Line edit (add/update/remove).
- `app/catalog/page.tsx` + `app/catalog/[sku]/page.tsx` — redirect 308 → `/productos*`.
- `next.config.mjs` — redirects server-side para `/catalog*`.

## API deltas R18 §11

- `POST /tx/pedidos/:id/lines` — add line (admin/vendedor/vde).
- `PATCH /tx/pedidos/:id/lines/:lineId` — update cantidad/precio.
- `DELETE /tx/pedidos/:id/lines/:lineId` — remove line.
- Reglas: solo state=draft|pending editable; scope vendedor validado.

## Advertencias R18

1. **Auth stub** (§12): los specs usan JWT HS256 stub (secret dev-only).
   NO certifica la ruta prod (firebase-admin + verify ID token + cookie
   HttpOnly). La suite `e2e-prod-auth` está vacía, placeholder.
2. **Mobile iOS Chromium** (§14): el project `mobile-ios` emula viewport
   iPhone SE con Chromium; NO reemplaza test real en Safari. No se puede
   concluir paridad iOS real.
3. **CSV no sustituye XLSX** (§11): ambos formatos conviven en `/exports/*`.
   Pipelines BI downstream pueden depender del XLSX con sheets.
4. **Drag/drop Planner** (§11): UI renderiza columnas pero NO persiste
   drops (schema PG sin plannerStage; legacy usaba Firestore write).

## Pre-push gate checklist

- `pnpm -r typecheck` — PASS (shared, db, api, web, f8-migrate).
- `pnpm --filter @shimano/api test` — 545 tests PASS.
- `pnpm --filter @shimano/web test` — 92 tests PASS.
- Playwright E2E — requiere api+web levantados; configurado `workers=1`.
- Legacy 3734 test suite — fuera del scope del worktree modern.
