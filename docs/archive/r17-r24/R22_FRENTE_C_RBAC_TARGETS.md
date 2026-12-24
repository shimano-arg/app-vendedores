# R22 Frente C — Fix RBAC regresión Targets

## Contexto

R21 Frente A (PR #1571) dejó el Hallazgo H1: `reader` podía `POST /targets`
y recibía `201 Created`. Legacy (`firestore.rules:817-821`) declara
targets admin/gerente-only. R22 §7 pide corregir y verificar.

## Diff handler Targets

`modern/apps/api/src/routes/targets.ts`:

Antes: `requireRole(['admin','reader','vendedor','vde'])` global; POST
solo validaba vendor-scope para vendedor/vde (reader pasaba).

Después: constantes `TARGETS_READ_ROLES = ['admin','reader','vendedor','vde']`
y `TARGETS_WRITE_ROLES = ['admin']`. GET usa READ; POST/PUT/DELETE
agregan `requireRole(TARGETS_WRITE_ROLES)` como middleware por verbo.

## Tabla pos+neg por rol (27 tests PASS)

`modern/apps/api/__tests__/behavior/rbac-targets-pos-neg.behavior.test.ts`

| Rol legacy | GET | POST | PUT | DELETE |
|------------|-----|------|-----|--------|
| admin      | 200 | 201  | 200 | 200    |
| gerente*   | 200 | 201  | 200 | 200    |
| viewer     | 200 | 403  | 403 | 403    |
| interno*   | 200 | 403  | 403 | 403    |
| vendedor   | 200 | 403  | 403 | 403    |

`*` gerente→claim admin; interno→claim vendedor.

## Mapeo legacy → modern

Detalle completo en `R22_RBAC_MAPEO_LEGACY_MODERN.md`.

- admin ↔ admin · gerente ↔ admin (merge `isAdminOrGerente()`).
- viewer ↔ reader · apoyo/operaciones ↔ reader (perfiles org).
- interno ↔ vendedor (merge) · vendedor ↔ vendedor.
- vde modern: scope VDE soporte (sap_vendors map).

## Otros administrativos auditados

| Endpoint             | Estado                           |
|----------------------|----------------------------------|
| POST /usuarios       | admin-only ✓ (sin cambios)       |
| POST /buyer/:cardCode| admin-only ✓                     |
| POST /tx/asig/assign | admin-only ✓                     |
| POST /tx/repartos    | admin-only ✓                     |
| POST /forecast       | admin-only ✓                     |
| POST /targets        | admin-only ✓ (FIX R22)           |
| PUT/DELETE /targets  | admin-only ✓ (refactor const)    |

## Persistencia SQL

`modern/apps/api/__tests__/behavior/targets-persist-sql.behavior.test.ts`:

- Fixture-mode (always-on): contrato response bodies + 403 sin leak PII.
- PG-mode (REQUIRE_PG=1): `SELECT target_ars FROM targets WHERE ...`
  verifica INSERT (admin POST), UPDATE (admin PUT), DELETE (admin), y
  negative persist (reader POST/PUT/DELETE → count/row intactos).

## E2E Playwright

`modern/apps/web/__tests__/e2e/rbac-ui-targets.spec.ts`:

- reader POST devtools → 403 `role_not_allowed` (no vendor_scope).
- vdi/vde POST devtools → 403.
- admin POST devtools → 201.
- UI gating: botón "Crear Target" invisible para reader; visible admin.
- 403 body `{error,code,required,got}` SIN leak (`vendedorId`,
  `targetArs`, `email`, `jwt` undefined).

## Gates

- `pnpm --filter @shimano/api run test` → 879 pass / 19 skip PG.
- `pnpm run typecheck` → 0 errors.
- `pnpm run lint` → 0 errors (1 warning pre-existente ajeno).
- NO `--admin`, NO `SKIP_PREPUSH`, NO force-push.
- Fixture-mode no es certificación única: PG-mode gated en CI.

## Archivos

Modificados:
- `modern/apps/api/src/routes/targets.ts`
- `modern/apps/api/__tests__/behavior/usuarios-permisos-rbac.behavior.test.ts`
- `modern/apps/web/__tests__/e2e/usuarios-permisos.spec.ts`

Creados:
- `modern/apps/api/__tests__/behavior/rbac-targets-pos-neg.behavior.test.ts`
- `modern/apps/api/__tests__/behavior/targets-persist-sql.behavior.test.ts`
- `modern/apps/web/__tests__/e2e/rbac-ui-targets.spec.ts`
- `R22_RBAC_MAPEO_LEGACY_MODERN.md`
- `R22_FRENTE_C_RBAC_TARGETS.md`

Copia espejo: `Desktop\RESPUESTAS\MODERNIZACION_MASTER\R22_FRENTE_C_RBAC_TARGETS.md`.
