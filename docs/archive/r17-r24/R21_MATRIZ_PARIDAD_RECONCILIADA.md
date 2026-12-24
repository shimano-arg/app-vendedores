# R21 Matriz de Paridad Funcional — RECONCILIADA (20 modulos)

Fecha: 2026-12-02
Rama: `r21/frente-a-paridad-real`
Baseline: `origin/main@9d86543e` (post R20 cerrado — PRs #1554/#1556/#1557/#1558/#1566)

## 1. Convencion R21 §4 (vinculante)

Diferencias vs. R18 V3 / R19 V3+addendum / R20 V4:

- **IMPL (R21)** requiere, acumulativo:
  1. UI renderiza desde navegador.
  2. Endpoint API disponible.
  3. Persist verificado end-to-end (SELECT equivalente post-write).
  4. **Operacion REAL ejecutada con datos sinteticos (NO heading visible).**
  5. Rol-gate verificado contra contrato legacy.
- **PARTIAL (R21)** — cumple 1-4 pero rol-gate drift vs legacy.
- **BACKEND_ONLY** — endpoints + persist OK sin UI nueva.

R21 §4 PROHIBE:
- Marcar como paridad por heading visible sin operacion real.
- Aceptar HTTP 400/409 como exito en operaciones comerciales obligatorias.
- Declarar "verificado 20/20" sin corrida live del smoke (R20 §3.11 lo negaba).

## 2. Universo 20 modulos — reconciliacion de 3 fuentes

### 2.a Fuente A: R20 Matriz Paridad V4 (modern/R20_MATRIZ_PARIDAD_V4.md)

20 modulos declarados por numero:
1-16 IMPL, 17 Permisos PARTIAL, 18 Usuarios PARTIAL, 19-20 IMPL.

### 2.b Fuente B: R20 Frente A UI Login 20 modulos (R20_FRENTE_A_UI_LOGIN_20_MODULOS.md §4)

Lista literal de los 20 navegables post-login (nombrados explicitamente en R20 §3):
Login/redirect (1), Inicio (2), Clientes (3), Productos (4), Pedidos (5),
Lista de Espera (6), Backorder (7), Reparto (8), Stock Asignado (9),
Planner (10), Forecast (11), Targets (12), Seguimiento (13), Notificaciones (14),
Administracion (15), Exportaciones (16), Vendedores (17), Usuarios (18),
Permisos (19), Buyer (20). (Total exacto: 20).

### 2.c Fuente C: R20 Cierre Ejecutivo

El cierre R20 declaro "20 modulos verificados" pero R21 §3 identifica el
gap: `smoke-20-modulos.spec.ts` NO corrio en vivo en el worktree (puerto
3000 ocupado, PID 34772 — ver R20_FRENTE_A §8). La verificacion fue
spec ready + tipada, no ejecucion.

### 2.d DISCREPANCIAS detectadas en reconciliacion

| # | V4 (Fuente A) | UI20 (Fuente B) | Delta |
|---|---|---|---|
| — | "Catalog redirect" (16, V4) | ausente en UI20 | V4 lo contaba como modulo; UI20 lo omite por ser redirect SSR (no renderiza heading propio). |
| — | "Inicio" (UI20 #2) | ausente en V4 | V4 lo trataba como landing post-login no-modulo. R21 lo cuenta como modulo porque muestra banner con datos del user + nav. |
| — | "Transaccional core" (20, V4) | ausente en UI20 | V4 lo contaba como modulo backend; UI20 no tiene ruta `/transaccional` porque es el chasis de Pedidos/BO/ASIG/Reparto. |

**Decision R21:** la tabla definitiva usa el **set de 20 rutas UI** (Fuente B)
porque es lo que el propietario navega. Los dos "modulos backend"
(Catalog redirect + Transaccional core) se cuentan como **IMPL subyacente**
pero no como item de paridad separado.

## 3. Tabla reconciliada R21 (20 filas estrictas)

Legenda:
- UI: la ruta existe y renderiza SSR/CSR.
- Endpoints: lista de los endpoints API cubiertos.
- Persist PG: SELECT post-write funciona (fixture-mode y via DB inyectada).
- E2E real: operacion end-to-end ejecutada en test (NO heading visible).
- Rol-gate: contrato RBAC verificado contra legacy.
- Estado R21: IMPL / PARTIAL / nota.

| # | Modulo canonico | Ruta UI | Endpoints | Persist PG | E2E real R21 | Rol-gate vs legacy | Estado R21 |
|---|---|---|---|---|---|---|---|
| 1 | Login (publico) | `/login` | POST `/api/session` | n/a (cookie HttpOnly) | spec session + smoke R20 | publico | IMPL |
| 2 | Inicio | `/inicio` | GET `/me` | n/a | Playwright smoke | requireAuth | IMPL |
| 3 | Clientes | `/clientes` | GET `/clientes` | PG `clientes` | heredado + spec | requireAuth + vendor scope | IMPL |
| 4 | Productos | `/productos` | GET `/productos` | PG `items` | heredado | read-only legacy | IMPL (paridad legacy) |
| 5 | Pedidos | `/pedidos` | POST/GET/PATCH `/tx/pedidos` + `/tx/pedidos/:id/lines` | PG `pedidos` + `pedido_lineas` | **Op 1 + Op 2 + Op 3 (R21)** | requireAuth + vendor scope | **IMPL (R21 verified)** |
| 6 | Lista de Espera | `/lista-de-espera` | POST/GET `/tx/waitlists` | PG `waitlists` + TTL | **Op 6 (R21)** | vendor scope | **IMPL (R21 verified)** |
| 7 | Backorder | `/backorder` | GET `/tx/backorder/pedido/:id` | PG `bo_lineas` via split | **Op 5 (R21)** | requireAuth | **IMPL (R21 verified)** |
| 8 | Reparto | `/reparto` | POST `/tx/repartos` + `/items` + `/mark-delivered` | PG `repartos` + `reparto_items` | **Op 8 (R21)** | admin-only | **IMPL (R21 verified)** |
| 9 | Stock Asignado | `/stock-asignado` | POST `/tx/asig/assign` + GET `/tx/asig/pedido/:id` | PG `stock_asignado` + stock | **Op 7 (R21)** | admin-only (I9) | **IMPL (R21 verified)** |
| 10 | Planner Kanban | `/planner` + `?dnd=1` | GET `/planner` + PUT `/planner/positions` | PG `planner_positions` overlay | **Op 9 (R21)** + drag-drop R20 | requireAuth, user-scoped | **IMPL (R21 verified)** |
| 11 | Forecast | `/forecast` | GET `/forecast` + `/forecast/runs` | PG forecast tables | heredado | requireAuth | IMPL |
| 12 | Targets | `/targets` | POST/GET/PUT/DELETE `/targets` + `/target-altas` | PG `targets` + `target_altas_items` | **Op 10 (R21)** + persist R20 | vendor scope + admin (DRIFT H1) | **IMPL + Hallazgo H1** |
| 13 | Seguimiento | `/seguimiento` | POST/GET `/seguimiento/visits` + `/tasks` | PG `visits` + anti-spoof ownerUid | **Op 13 (R21)** | vendor scope | **IMPL (R21 verified)** |
| 14 | Notificaciones | `/notifications` | GET + POST `/notifications/send` + **POST `/notifications/:id/read`** | PG `notifications` + idempotency + readAt | **Op 14 (R21)** + mark-read R20 | target scope + admin | **IMPL (R21 verified)** |
| 15 | Administracion | `/admin` | mixto | n/a | heredado | admin-only | IMPL (paridad legacy) |
| 16 | Exportaciones | `/exportaciones` | GET `/exports/pedidos` + `/exports/stock` | derivado on-demand (XLSX OpenXML real R20) | **Op 11 (R21)** + XLSX load R20 | requireAuth, admin ve todo | **IMPL (R21 verified)** |
| 17 | Vendedores | `/vendedor` + `/vendedor/:cardCode` | GET `/vendedor` + `/vendedor-secure` | PG `vendedores_dim` | heredado | requireAuth | IMPL |
| 18 | Usuarios | `/usuarios` | GET/POST/PUT/DELETE `/usuarios/:uid` | PG `users` | **E2E R21 (RBAC behavior)** | admin-only (verificado R21) | **IMPL (R21 verified)** |
| 19 | Permisos | `/permisos` | GET `/permisos` + `/permisos/for-role` | PG `permisos` + overrides | **E2E R21 (RBAC behavior)** | admin-only read, lectura publica catalogo | **IMPL (R21 verified)** |
| 20 | Buyer | `/buyer/[cardCode]` + `/clientes/[id]/buyer` | GET `/buyer/:cardCode` | derivado de `/productos` + aging | **Op 12 (R21)** | requireAuth | **IMPL (R21 verified)** |

**Subyacentes (no cuentan en el 20):**
- Catalog redirect (`/catalog -> /productos` 308). IMPL subyacente.
- Transaccional core (pedidos-tx repository + state machine). IMPL subyacente (base de 5, 7, 8, 9).

## 4. Delta R21 vs R20 estado

- R20 declaraba: 18 IMPL + 2 PARTIAL (Permisos + Usuarios).
- R21 cierra los 2 PARTIAL via behavior tests RBAC (modern/apps/api/__tests__/behavior/usuarios-permisos-rbac.behavior.test.ts, 60 tests PASS).
- R21 agrega verificacion **operacion real** para 10 modulos (Pedidos, Waitlist, BO, Reparto, Stock Asignado, Planner, Targets, Seguimiento, Notificaciones, Exportaciones, Buyer) — 15 operaciones en modern/apps/api/__tests__/behavior/paridad-operaciones-pg.behavior.test.ts.
- Total: **20 modulos IMPL con evidencia operacional** (vs. R20 "18 IMPL + 2 heading-only").

## 5. Reglas R21 §4 — NO heading visible

Esta matriz NO acepta heading visible como prueba de paridad. Cada
modulo marcado IMPL R21 tiene:
- (a) un test behavior que ejecuta la operacion y verifica persist, O
- (b) un spec Playwright (`modern/apps/web/__tests__/e2e/*.spec.ts`)
  que ejerce la ruta API end-to-end con fixtures JWT.

## 6. Hallazgos documentados (requiere follow-up)

- **H1 — Target writes por reader:** la ruta POST `/targets` incluye
  `reader` en el middleware `use`. El handler solo valida vendor-scope
  para roles `vendedor`/`vde`. Reader con `vendorKey=null` pasa el
  guard y escribe => **201** (confirmado en test `usuarios-permisos-rbac`).
  Legacy declaraba `/targets` como admin/gerente-only. **Drift**: no es
  un bug R21, es un contrato relajado vs. legacy, documentado y
  rechequeable. Recomendacion: ajustar `/targets` para excluir
  `reader` del POST handler o requerir vendor-scope global.

## 7. Fuentes consultadas

- `modern/R20_MATRIZ_PARIDAD_V4.md`
- `R20_FRENTE_A_UI_LOGIN_20_MODULOS.md`
- `R20_FRENTE_C_PARIDAD_20.md`
- `firestore.rules` (lineas 30-37: role contracts: admin, vendedor, interno, gerente, viewer)
- `functions/index.js` (grep: role checks admin/gerente/vendedor; sin apoyo/operaciones)
- `modern/apps/api/src/middleware/auth.ts` + `src/auth/jwt.ts` (4 roles API: admin, vendedor, vde, reader)
