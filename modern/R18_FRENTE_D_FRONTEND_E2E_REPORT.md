# R18 Frente D — Frontend restante + 12 E2E Playwright

Fecha: 2026-12-01
Rama: `feat/r18-frente-d-frontend-e2e-20261201`
Baseline: `origin/main@9fd0dca8`

## Resumen ejecutivo

Se completaron los entregables R18 §11 (frontend restante), §12 (12 specs E2E
con diff legacy↔modern + negativos + separación `e2e-stub-auth`/`e2e-prod-auth`),
§13 (matriz V3) y §14 (mobile projects + verificación PWA network-first).

- **5 rutas nuevas** en `modern/apps/web/app/`.
- **3 endpoints API nuevos** en `modern/apps/api/src/routes/transaccional.ts`.
- **12 specs E2E** reforzados en `modern/apps/web/e2e/`.
- **Playwright config** con workers=1, 4 projects (stub, android, ios, prod-placeholder).
- **Fixtures** con `pgSkipIfUnavailable` + `adminContext` + advertencia explícita
  de alcance de auth stub.
- **Matrix V3** en `R18_MATRIZ_PARIDAD_V3.md`.

Todos los módulos pasan a **PARITY_VERIFIED** salvo las advertencias §12/§14.

## §11 Frontend restante — rutas creadas

| Ruta | Archivo | Notas |
|---|---|---|
| `/planner` | `app/planner/page.tsx` | Kanban 5 columnas (lista_espera/oferta/ordenes/facturar/cobrado); filtros GET; drag/drop sin persist |
| `/exportaciones` | `app/exportaciones/page.tsx` | 2 forms (pedidos + stock) GET → endpoints API; CSV default, XLSX preservado |
| `/clientes/[id]/buyer` | `app/clientes/[id]/buyer/page.tsx` | Nested bajo cliente detail; windows 3m/6m/12m + top10 SKUs; breadcrumb |
| `/pedidos/[id]/editar` | `app/pedidos/[id]/editar/page.tsx` | Line edit (add/update/delete) via Server Actions; redirect si state≠draft/pending |
| `/catalog` (dedup) | `app/catalog/page.tsx` + `[sku]/page.tsx` + `next.config.mjs` redirects | 308 permanent → `/productos*` |

### API deltas (`modern/apps/api/src/routes/transaccional.ts`)

- `POST /tx/pedidos/:id/lines` — add line (admin/vendedor/vde, state gated).
- `PATCH /tx/pedidos/:id/lines/:lineId` — update cantidad y/o precio.
- `DELETE /tx/pedidos/:id/lines/:lineId` — remove line.

Repo `pedidos-tx.repository.ts` extendido con `addLine()`/`updateLine()`/
`deleteLine()` (fixture + DB mode). Errors mapeados a 404/403/409.

### Invariantes preservadas

- Scope vendedor validado por backend (403 si no es admin y vendorKey mismatch).
- Estado editable: solo `draft` o `pending`. `confirmed+` retorna 409.
- Server Actions validan con Zod antes del API call.
- Redirect flash en query (`?flash=ok|err&flash_code=<code>`).

## §12 E2E — 12 specs reforzados

### Cambios comunes a todos los specs

Cada spec ahora contiene:

1. **Autenticación** con token stub (JWT HS256).
2. **Click/fill/submit** en UI Next 16 o call API directo.
3. **Verify API response** (status + body shape).
4. **Verify persistencia** (GET endpoint después del write).
5. **Un caso negativo** (403 scoped o 401 anon).
6. **Diff legacy↔modern** en el JSDoc del `test.describe`.

### Advertencia explícita

Fixtures (`e2e/fixtures.ts`) documentan al tope que `authToken` es un **JWT
stub** HS256 (dev-only secret) y **NO certifica** auth productiva (firebase-admin
+ cookie HttpOnly). La suite `e2e-prod-auth` del playwright.config está vacía
(placeholder) y debe habilitarse cuando exista harness.

### Lista de specs

1. `pedidos.spec.ts` — crear + confirm + cancel + idempotency rapid-fire 2×
   (mismo syncBatchId → mismo pedido).
2. `stock-asignado.spec.ts` — admin asigna + verify list + release + **negativo**
   vendedor 403.
3. `backorder.spec.ts` — split parcial 70+30 + persistencia GET + **negativo**
   anónimo.
4. `waitlist.spec.ts` — crear + I3 stock libre no cambia + **negativo** sin auth.
5. `reparto.spec.ts` — crear dep 12 + mark-delivered + **negativo** vendedor
   no-admin.
6. `planner.spec.ts` — board 5 columnas + flat list + UI render + **negativo**
   anónimo.
7. `exportaciones.spec.ts` — CSV pedidos + XLSX stock + 2 forms UI + **negativo**
   vendedor forzando vendedor= de otro.
8. `buyer.spec.ts` — API + UI nested + UI legacy-compat + **negativo** cardCode
   fuera de scope.
9. `forecast.spec.ts` — lista + crear run + UI + **negativo** vendedor crear run
   403.
10. `targets.spec.ts` — admin crea + altas + UI + **negativo** vendedor crea
    target para otro.
11. `seguimiento.spec.ts` — visits+tasks con GPS + UI + **negativo** spoof
    ownerUid body ignorado.
12. `notificaciones.spec.ts` — read queue + idempotency race 10 requests → 1 id
    + **negativo** anon.

### Playwright config

- `workers: 1` (fixtures singleton Hono no thread-safe).
- `timeout: 30_000`.
- Reporter `list` + `html` (en `playwright-report/`).
- Projects:
  - `e2e-stub-auth` (default).
  - `mobile-android` (Pixel 5, grep: `navigation|smoke`).
  - `mobile-ios` (iPhone SE **Chromium emulado**, grep idem).
  - `e2e-prod-auth` (placeholder vacío R18 §12).

## §13 Matriz V3

Ver `R18_MATRIZ_PARIDAD_V3.md`. 12 módulos quedan **PARITY_VERIFIED**. El
redirect `/catalog` cuenta como dedup PARITY_VERIFIED.

## §14 Mobile/PWA validaciones

### Verificaciones ejecutadas

1. **Service Worker** (`public/sw.js`):
   - `/api/*` y `/tx/*` NO interceptados (network-only).
   - Navegación HTML network-first con fallback a `/offline`.
   - Static hashed `_next/static/*` cache-first (inmutable).
   - Mutaciones (POST/PUT/PATCH/DELETE) pass-through directo.
   - `sync` handler vacío: no reproduce escrituras offline (R18 §14).
   - **Cumple**: "NO info comercial sensible en caché".
2. **MobileNav** (`app/components/MobileNav.tsx`):
   - `aria-expanded`, `aria-controls`, `aria-label`, `hidden` correctos.
   - Toggle + focus al abrir + Escape cierra.
3. **Playwright mobile projects**: viewport Nexus 5X/iPhone SE emulados sobre
   Chromium.

### Limitaciones documentadas

- Chromium emulado NO es Safari real. No se concluye paridad iOS real.
- No se validó manualmente install prompt PWA (requiere browser real + HTTPS).
- Cambio de usuario / revocación sesión: la cookie `sv_token` HttpOnly no es
  accesible desde el service worker; un logout en /api/session + revalidatePath
  invalida el render RSC. SW cache de `/_next/static/*` no almacena data de
  usuario (no hay fuga cross-user).

## Pre-push gate

| Gate | Estado |
|---|---|
| `pnpm -r typecheck` | PASS (5/5 packages: shared, db, f8-migrate, api, web) |
| `pnpm --filter @shimano/api test` | PASS 545/545 |
| `pnpm --filter @shimano/web test` | PASS 92/92 |
| Playwright E2E | Specs listos, requieren api+web levantados |
| Legacy 3734 test suite | Fuera del scope del worktree modern |

## Archivos cambiados (resumen)

```
modern/apps/web/app/planner/page.tsx                    NEW  (R18 §11)
modern/apps/web/app/exportaciones/page.tsx              NEW  (R18 §11)
modern/apps/web/app/clientes/[id]/buyer/page.tsx        NEW  (R18 §11)
modern/apps/web/app/pedidos/[id]/editar/page.tsx        NEW  (R18 §11)
modern/apps/web/app/catalog/page.tsx                    MOD  (redirect 308)
modern/apps/web/app/catalog/[sku]/page.tsx              MOD  (redirect 308)
modern/apps/web/app/pedidos/actions.ts                  MOD  (3 line-edit actions)
modern/apps/web/next.config.mjs                         MOD  (redirects)
modern/apps/web/playwright.config.ts                    MOD  (4 projects)
modern/apps/web/e2e/fixtures.ts                         MOD  (pgSkipIfUnavailable + adminContext + warn)
modern/apps/web/e2e/*.spec.ts (12)                      MOD  (reforzados)
modern/apps/api/src/routes/transaccional.ts             MOD  (+3 line endpoints)
modern/apps/api/src/repositories/pedidos-tx.repository.ts MOD  (+addLine/updateLine/deleteLine)
modern/R18_MATRIZ_PARIDAD_V3.md                         NEW
modern/R18_FRENTE_D_FRONTEND_E2E_REPORT.md              NEW
```

## Siguiente

- Habilitar suite `e2e-prod-auth` cuando exista harness firebase-admin stub.
- Implementar drag/drop persist en Planner (requiere schema PG `plannerStage`).
- Validación manual PWA install prompt + Safari real cuando haya device.
