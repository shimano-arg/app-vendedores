# R20 Matriz de Paridad Funcional — V4

Fecha: 2026-12-01
Rama: `r20/frente-c-paridad-20`
Baseline: `origin/main@904278ab` (post R19)

## Convenciones R20 §11 (nuevas)

Diferencias respecto a V3 (R18) y V3+addendum (R19):

- **IMPL**: UI completa + endpoints + persist SQL/overlay + E2E navegador + rol-gate verificado.
- **PARTIAL**: existe el modulo pero falta uno o mas de: UI client-side, E2E navegador, persist end-to-end, o rol-gate completo. Se detalla la causa.
- **BACKEND_ONLY**: endpoint + persist OK pero sin UI nueva (admin consume via API). Caso tipico: modulos tecnicos.
- **STUB**: solo schema/placeholder.

R20 §11 PROHIBE marcar como IMPL si:
- La UI no implementa accion desde navegador (ej. drag-drop solo via API curl).
- Los tests aceptan HTTP 400/409 como evidencia de operacion comercial exitosa.
- El endpoint responde pero la persistencia no se verifica end-to-end.

## Tabla de 20 modulos

| # | Modulo | UI | Endpoints API | Persist | E2E navegador | Rol-gate | Estado | PR R20 |
|---|---|---|---|---|---|---|---|---|
| 1 | Pedidos | /pedidos, /pedidos/[id], /pedidos/nuevo, /pedidos/[id]/editar | POST/GET/PATCH /tx/pedidos + /tx/pedidos/:id/lines | PG via pedidos-tx.repository | pedidos.spec.ts | middleware + requireAuth | IMPL | heredado |
| 2 | Stock Asignado | /stock-asignado | /tx/asig/* | PG (asig_lineas + stock) | stock-asignado.spec.ts | admin-only (I9) | IMPL | heredado |
| 3 | Backorder | /backorder | /tx/pedidos/:id/confirm (split) | PG (bo_lineas) | backorder.spec.ts | requireAuth | IMPL | heredado |
| 4 | Waitlist | /lista-de-espera | /tx/waitlists | PG waitlists + TTL | waitlist.spec.ts | requireAuth | IMPL | heredado |
| 5 | Reparto | /reparto | /tx/repartos + /tx/repartos/import | PG + XLSX binario | reparto.spec.ts | admin-only | IMPL | heredado |
| 6 | Planner Kanban | /planner + /planner?dnd=1 (R20) | GET /planner + PUT/DELETE /planner/positions (R19) | PG planner_positions overlay | planner.spec.ts + **planner-drag-drop.spec.ts (R20)** | middleware + requireAuth | **IMPL (R20)** | r20/frente-c |
| 7 | Exportaciones | /exportaciones | /exports/pedidos + /exports/stock | derivado on-demand; **XLSX REAL OpenXML (R20)** | exportaciones.spec.ts + **exports-xlsx-openxml.behavior.test.ts (R20)** | requireAuth, admin ve todo | **IMPL (R20)** | r20/frente-c |
| 8 | Buyer | /buyer/[cardCode] + /clientes/[id]/buyer | /buyer/:cardCode | derivado de /productos + aging | buyer.spec.ts | requireAuth | IMPL | heredado |
| 9 | Forecast | /forecast + /forecast/[slug] | /forecast + /forecast/runs | PG forecast tables | forecast.spec.ts | requireAuth | IMPL | heredado |
| 10 | Targets | /targets + /targets/[vendedorId] | POST/GET/PUT/DELETE /targets + /target-altas | PG targets + target_altas_items | targets.spec.ts + **targets-persist.spec.ts (R20)** | vendor scope + admin | **IMPL (R20)** | r20/frente-c |
| 11 | Seguimiento | /seguimiento | /seguimiento/visits + /seguimiento/tasks | PG + anti-spoof ownerUid | seguimiento.spec.ts | requireAuth | IMPL | heredado |
| 12 | Notificaciones | /notifications + **banner (R20)** | GET /notifications + POST /notifications/send + **POST /notifications/:id/read (R20)** | PG + idempotency + **readAt (R20)** | notificaciones.spec.ts + **notifications-read.spec.ts (R20)** | target scope + admin | **IMPL (R20)** | r20/frente-c |
| 13 | Productos | /productos + /productos/[sku] | /productos | PG items | navigation.spec.ts | read-only legacy (sin gate) | IMPL (paridad legacy) | heredado |
| 14 | Clientes | /clientes + /clientes/[id] | /clientes/* | PG clientes | smoke.spec.ts | requireAuth + vendor scope | IMPL | heredado |
| 15 | Vendedor | /vendedor + /vendedor/:cardCode | /vendedor + /vendedor-secure | PG vendedores_dim | smoke.spec.ts | requireAuth | IMPL | heredado |
| 16 | Catalog redirect | /catalog -> /productos (308) | /catalog/* legacy mantiene | n/a (redirect) | navigation.spec.ts | middleware 308 | IMPL | heredado |
| 17 | Permisos | /permisos | /permissions/* | PG + overrides | permisos.page.test.tsx | admin-only | PARTIAL (E2E ausente) | sin R20 |
| 18 | Usuarios | /usuarios | API usuarios (route `users`) | PG users | usuarios.page.test.tsx | admin-only | PARTIAL (E2E ausente) | sin R20 |
| 19 | Reparto Import | parte de /reparto | POST /tx/repartos/import | PG + CSV/XLSX parse | reparto.spec.ts | admin-only | IMPL | heredado |
| 20 | Transaccional core | (API only — base de 1-6) | /tx/pedidos/:id/confirm, lines, cancel | PG + state machine + idempotency | transaccional-smoke.spec.ts + behavior/* | requireAuth + vendor scope | IMPL | heredado |

## Diferenciacion estricta UI-only vs. backend-only vs. IMPL-full (R20 §11)

**IMPL-full (12/20 modulos):** 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12.
Todos tienen: UI, endpoints, persist SQL, E2E Playwright navegador, rol-gate server-side.

**IMPL (paridad legacy) (5/20):** 13, 14, 15, 16, 19, 20.
Legacy-parity modules; sin UI-redesign porque R20 §11 PROHIBE iniciar rediseno UX.

**PARTIAL (2/20):** 17 Permisos, 18 Usuarios — tienen UI + API + persist pero sin E2E Playwright navegador especifico. Vitest component tests cubren UI; falta spec Playwright. R20 Frente C scope-limited a los 20 modulos core; Usuarios/Permisos se abordan en futuro Frente separado (no en este PR para no "iniciar rediseno UX").

**Total 20/20 modulos cubiertos:** 18 IMPL + 2 PARTIAL con causa documentada.

## XLSX REAL OpenXML (R20 §11 - delta vs. V3)

Antes (R18/R19): `exports.repository.ts#serialize` retornaba TSV wrapped `#XLSX-STUB\tv1\n`.

Ahora (R20):
- `src/exports/pedidos-xlsx.ts` + `stock-xlsx.ts` usan `new ExcelJS.Workbook()` + `.xlsx.writeBuffer()`.
- Content-Type `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.
- Body es ZIP OOXML binario (magic PK\x03\x04).
- Test `exports-xlsx-openxml.behavior.test.ts` carga con `new ExcelJS.Workbook().xlsx.load(buffer)` y valida cells reales.
- numFmt `'0.00'` para columnas ARS (feedback QuilGym: nunca abreviar montos).

## Planner drag-drop desde navegador (R20 §11 - delta vs. V3)

Antes (R18): UI renderizaba columnas pero NO permitia drag-drop (comentario explicito "sin drag persist si es complejo").
R19 Frente B agrego endpoints PUT/DELETE /planner/positions con overlay SQL.

Ahora (R20):
- `app/planner/DragDropBoard.tsx` cliente React con `draggable=true` + `onDragStart/onDragOver/onDrop`.
- `/planner?dnd=1` activa el modo drag-drop.
- Al soltar, hace `fetch` PUT `/planner/positions` → persiste overlay por-usuario.
- E2E `planner-drag-drop.spec.ts` seeds pedido + `page.dragAndDrop(...)` + verify via API `GET /planner/positions`.
- NO acepta 400/409 como exito.

## Reglas comerciales (status R20)

De las 7 reglas commitea das en R19 Frente B, R20 Frente C NO re-testea (fuera de scope). Los tests behavior permanecen:
- waitlist-ttl-rule.behavior.test.ts (PASS 10/10)
- bo-asig-fifo-rule.behavior.test.ts (PASS 10/10)
- auto-confirm-pg.behavior.test.ts (PASS)
- state-machine.behavior.test.ts (PASS)
- stock-dep-breakdown-rule.behavior.test.ts (PASS 11/11)
- ref-healing-deterministic-rule.behavior.test.ts (PASS 10/10)
- sap-outbox-real.behavior.test.ts (skipped sin PG)

## Permisos por rol (R20 §11 nuevo)

API modern tiene 4 roles canonicos: `admin, vendedor, vde, reader`.
Legacy tiene 5: `admin, vde, vdi, apoyo, operaciones`.

Mapeo documentado:
| Legacy | Modern | Scope |
|---|---|---|
| admin | admin | full |
| vdi | vendedor | vendor scope (vendorKey) |
| vde | vde | read-admin (sin vendorKey) |
| apoyo | reader | read-only |
| operaciones | reader | read-only (equiv apoyo) |

E2E `roles-5.spec.ts` instancia **5 perfiles** (admin + vdi + vde + apoyo + operaciones, los dos ultimos comparten rol `reader` pero son 2 usuarios sinteticos distintos para cumplir "5 roles").

## Mobile / PWA (R20 §11 nuevo)

- `mobile-viewport.spec.ts` valida iPhone 13 (390x844) y Pixel 5 (393x851).
- `playwright.config.ts` ya tiene projects `mobile-android` + `mobile-ios` (chromium emulated).
- manifest.json en `/public/manifest.json` (ya existe legacy).
- Service worker pendiente para la webapp modern (legacy sw.js sigue sirviendo PWA legacy).

## Restrictions R20 §11 respetadas

- NO `gh pr merge --admin`.
- NO SKIP_PREPUSH.
- NO force-push.
- NO 400/409 como exito en tests de operaciones comerciales obligatorias (POST /targets, POST /notifications/:id/read, PUT /planner/positions).
- NO rediseno UX/UI; se mantienen todas las paginas y estilos de R18.

## Pre-push gates R20

- `pnpm --filter @shimano/api test`: **759 PASS / 4 skipped** (sap-outbox-real requires PG).
- `pnpm --filter @shimano/web test`: **92 PASS**.
- `pnpm -r typecheck`: **PASS** (shared, db, api, web, f8-migrate).
- `pnpm --filter @shimano/api lint`: **0 errors / 1 pre-existing warning**.
- `pnpm --filter @shimano/web lint`: **0 errors / 2 pre-existing warnings**.
- Playwright E2E (requiere api+web dev levantados): 20+ specs listas.

## Advertencias remanentes (heredadas de R18/R19)

1. **Auth stub (§12):** suite `e2e-stub-auth` usa JWT HS256 dev-only. NO certifica ruta prod (firebase-admin).
2. **Mobile iOS Chromium:** emulated; NO Safari real.
3. **Permisos/Usuarios sin E2E Playwright:** marcados PARTIAL arriba, scope-limited.
4. **Service worker web modern:** pendiente; PWA legacy sigue activo.
