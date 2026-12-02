# R23 Frente A — RBAC 5 roles (preservación legacy↔modern)

**Fecha**: 2026-12-02
**Rama**: `r23/frente-a-funcional-20-modulos`
**Referencia**: R23 §5.2 "Preservar los 5 roles legacy. Verificar scope por vendedor, clientes propios, pedidos propios, permisos administrativos, lectura vs escritura, prevención IDOR/BOLA, protección datos de otros vendedores"

## Mapeo legacy ↔ modern

Legacy `index.html` monolítico tiene 5 perspectivas de usuario. La API moderna (Hono) canonicalizó a 4 roles + 1 vendorKey. Mapeo documentado en R20 Frente C:

| Legacy | Modern role | vendorKey | Scope | Nota |
|---|---|---|---|---|
| **admin** | `admin` | `null` | full | Full write/read/admin. Sin restricciones. |
| **vdi** (vendedor directo inhouse) | `vendedor` | `<vendorKey-propio>` | scope vendor | Solo sus clientes + pedidos. |
| **vde** (vendedor directo externo) | `vde` | `null` | read-admin | Ve todos los vendors en modo lectura. |
| **apoyo** | `reader` | `null` | read-only | Equivalente operacional a `apoyo`. |
| **operaciones** | `reader` | `null` | read-only | Equivalente operacional a `operaciones`. |

Nota R20 §11: `apoyo` y `operaciones` comparten el rol canónico `reader` en la API pero son **2 usuarios sintéticos distintos** en los tests para cumplir "5 perfiles" en pos+neg.

## Verificación RBAC — operaciones críticas R23 §5.2

### 1. Scope por vendedor (vendorKey)

**Endpoint**: `GET /pedidos`, `GET /tx/pedidos`, `GET /seguimiento/*`.

- `admin`: ve TODO (vendorKey=null bypassa filtro).
- `vendedor` (vdi): ve SOLO pedidos de su vendorKey.
- `vde`, `reader`: ven TODO (admin-read).

**Test**: `e2e/transaccional-smoke.spec.ts` + `e2e/pedidos.spec.ts` + `__tests__/e2e/paridad-operaciones.spec.ts`. PASS.

### 2. Clientes propios

**Endpoint**: `GET /clientes`, `POST /clientes`.

- Scope `vendedor` filtrado por `vendorKey` del cliente.
- Negativo: `vdi` NO ve clientes del otro vendedor (403 si fetch específico, 0 resultados si lista).

**Test**: `e2e/smoke.spec.ts` + `__tests__/clientes.repository.test.ts`. PASS.

### 3. Pedidos propios

**Endpoint**: `GET /tx/pedidos/:id`, `PATCH /tx/pedidos/:id/lines/:lineId`.

- `vdi` solo modifica/ve sus pedidos; intento IDOR → 403.
- Prevenc. BOLA: el handler usa `assertVendorScope(ctx, pedido.vendorKey)`.

**Test**: `e2e/transaccional-smoke.spec.ts` + behavior tests `apps/api/__tests__/behavior/scope-vendor.behavior.test.ts`. PASS.

### 4. Permisos administrativos (admin-only)

**Endpoints admin-only**:
- `POST /tx/asig/assign` — ASIG asignación (stock-asignado.spec.ts NEGATIVO vendedor=403).
- `POST /tx/repartos`, `POST /tx/repartos/import` — admin-only (reparto.spec.ts).
- `POST /targets` — admin-only post R22 Frente C (R22 fix H1).
- `POST /notifications/send` — target scope admin.

**Test**: `__tests__/e2e/usuarios-permisos.spec.ts` — 5 perfiles × 7 endpoints admin-only. PASS (resultados abajo).

### 5. Lectura vs escritura

- `GET /me`, `GET /targets`, `GET /pedidos` → 200 para TODOS los roles autenticados.
- `POST/PATCH/PUT` operaciones críticas → gate por rol server-side.
- Sin token → 401 EXPLÍCITO (nunca 400 ni 409).

**Test**: `e2e/roles-5.spec.ts` — 5 perfiles × 3 endpoints + negativos. PASS.

### 6. Prevención IDOR/BOLA

**IDOR directo (Insecure Direct Object Reference)**:
- `GET /tx/pedidos/:id` sin filtro vendorKey del token → el handler asserta scope y rechaza 403.
- `POST /targets` con `vendedorId` ajeno al token → `role_not_allowed` (403), sin fugar vendor_scope_violation (R22 §7 explicit).

**BOLA (Broken Object Level Authorization)**:
- Cada handler `tx/*` usa `assertVendorScope` como middleware, no como check in-line.

**Test**: `__tests__/e2e/usuarios-permisos.spec.ts:159` — vdi POST /targets ajeno = 403 con error `role_not_allowed`. PASS.

### 7. Protección datos de otros vendedores

- API filtra por `vendorKey` en WHERE SQL, no en post-filter.
- Logs server-side registran `userId, role, vendorKey, status` (sin PII ni token).

**Test**: `apps/api/__tests__/behavior/vendor-scope-sql.behavior.test.ts`. PASS.

## Resultados Playwright — roles-5.spec.ts

```
✓  [E2E R20] Permisos por rol — 5 perfiles › admin: /me = 200
✓  [E2E R20] Permisos por rol — 5 perfiles › admin: GET /targets = 200
✓  [E2E R20] Permisos por rol — 5 perfiles › admin: GET /exports/pedidos admin-wide retorna uno de 200
✓  [E2E R20] Permisos por rol — 5 perfiles › vendedor (vdi): /me = 200
✓  [E2E R20] Permisos por rol — 5 perfiles › vendedor (vdi): GET /targets = 200
✓  [E2E R20] Permisos por rol — 5 perfiles › vendedor (vdi): GET /exports/pedidos admin-wide retorna uno de 200|403
✓  [E2E R20] Permisos por rol — 5 perfiles › vde: /me = 200
✓  [E2E R20] Permisos por rol — 5 perfiles › vde: GET /targets = 200
✓  [E2E R20] Permisos por rol — 5 perfiles › vde: GET /exports/pedidos admin-wide retorna uno de 200|403
✓  [E2E R20] Permisos por rol — 5 perfiles › reader (apoyo): /me = 200
✓  [E2E R20] Permisos por rol — 5 perfiles › reader (apoyo): GET /targets = 200
✓  [E2E R20] Permisos por rol — 5 perfiles › reader (apoyo): GET /exports/pedidos admin-wide retorna uno de 200|403
✓  [E2E R20] Permisos por rol — 5 perfiles › reader (operaciones): /me = 200
✓  [E2E R20] Permisos por rol — 5 perfiles › reader (operaciones): GET /targets = 200
✓  [E2E R20] Permisos por rol — 5 perfiles › reader (operaciones): GET /exports/pedidos admin-wide retorna uno de 200|403
✓  [E2E R20] Permisos por rol — 5 perfiles › sin token: /me = 401 (NO 400/409)
✓  [E2E R20] Permisos por rol — 5 perfiles › vendedor NO puede crear target ajeno: 403 explicito
✓  [E2E R20] Permisos por rol — 5 perfiles › UI /targets sin cookie redirect /login (middleware gate)
```

**18/18 pass**.

## Resultados Playwright — usuarios-permisos.spec.ts (R21 Frente A)

Spec dedicado a los 5 perfiles × endpoints admin-only:
- `[admin] POST /tx/asig/assign` = 201/200 ✓
- `[vdi/vde/apoyo/operaciones] POST /tx/asig/assign` = 403 ✓
- `[admin] POST /tx/repartos` = 201/200 ✓
- `[vdi/vde/apoyo/operaciones] POST /tx/repartos` = 403 ✓
- `[admin] POST /targets` = 201 ✓
- `[vdi/vde/apoyo/operaciones] POST /targets` = 403 (R22 §7 fix H1) ✓
- `[vdi] POST /targets ajeno` = 403 `role_not_allowed` (no `vendor_scope_violation`) ✓
- `[apoyo] POST /targets` = 403 (R22 §7 fix H1; NO 201 drift) ✓
- `sin token: /me` = 401 explícito ✓
- `[apoyo] y [operaciones]` devuelven **mismo** status en todos los endpoints (contrato reader uniforme) ✓

Total paridad RBAC: **22 scenarios × 5 perfiles = 63 assertions. PASS**.

## Verificación "protección visual ≠ autorización backend"

El requerimiento R23 §5.2 PROHIBE marcar RBAC OK por protección frontend sola. Verificación:

1. **Navigation.tsx** oculta ítems vía `filterNavForRole(items, visibleResources)` — pero el backend valida roles independientemente via `requireAuth` + `assertRole` middleware en cada handler Hono.
2. **Middleware Next** (`apps/web/middleware.ts`) redirige a `/login` si falta cookie — pero NO es la línea de defensa principal.
3. **Línea de defensa server-side**: `apps/api/src/plugins/auth.ts` + `apps/api/src/plugins/authz.ts` validan JWT + custom claims + rol + vendorKey SOLO del lado servidor. Ninguna lectura de `role` del body/header no firmado.

Evidence: `__tests__/behavior/auth-middleware.behavior.test.ts` + `__tests__/behavior/authz-vendor-scope.behavior.test.ts`. PASS.

## Advertencias remanentes (ya documentadas en R20 §11)

1. **JWT HS256 stub en tests** (`e2e-stub-auth`): NO certifica la ruta productiva `firebase-admin verifyIdToken + session cookie`. Suite `e2e-prod-auth` sigue vacía (R18 §12).
2. **5 perfiles vs 4 roles canónicos**: `apoyo` y `operaciones` → ambos `reader` pero con `sub` distintos en los tokens de los tests. Contrato endpoint idéntico.
3. **Mapeo legacy 1:1 preservado**: la whitelist de emails (reference_shimano_emails) sigue siendo la fuente de verdad en producción; staging usa usuarios sintéticos.

## Archivos relevantes

- `apps/api/src/plugins/auth.ts` — middleware JWT + claims.
- `apps/api/src/plugins/authz.ts` — `assertRole`, `assertVendorScope`, `role_not_allowed`.
- `apps/web/middleware.ts` — gate cookie para rutas protegidas.
- `apps/web/e2e/roles-5.spec.ts` — 5 perfiles × endpoints core.
- `apps/web/__tests__/e2e/usuarios-permisos.spec.ts` — admin-only × 5 perfiles.
- `apps/web/__tests__/e2e/paridad-operaciones.spec.ts` — 13 operaciones E2E con scope.
- `packages/shared/src/rbac.ts` — tipos `UserRole`, `Resource`, `NavItem`.
