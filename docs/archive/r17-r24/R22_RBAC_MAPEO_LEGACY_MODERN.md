# R22 Frente C — Mapeo RBAC Legacy → Modern

## 1. Fuentes auditadas

- `firestore.rules` (817-821): `match /targets`.
- `firestore.rules` (22-37): declaración de roles legacy
  (`role()`, `isAdmin`, `isViewer`, `isVendor`, `isInterno`, `isGerente`,
  `isAdminOrGerente`, `isReader`).
- `firestore.rules` (1372-1375): `match /vdi_target_altas`.
- `functions/index.js:1572`: `role === 'admin' || role === 'gerente'`
  (whitelist en CF `createAlta`).
- `modern/apps/api/src/auth/jwt.ts:44`: `UserRole` canónico modern.
- `modern/apps/api/src/middleware/auth.ts`: `requireRole`, `assertVendorScope`.

## 2. Roles legacy observados en firestore.rules

| Rol legacy | Funciones helper                                       |
|------------|--------------------------------------------------------|
| `admin`    | `isAdmin()`, `isAdminOrGerente()`, `isReader()`        |
| `gerente`  | `isGerente()`, `isAdminOrGerente()`, `isReader()`      |
| `viewer`   | `isViewer()`, `isReader()`                             |
| `interno`  | `isInterno()`, `isReader()`                            |
| `vendedor` | `isVendor()`, `isReader()`                             |

Nota: `isReader()` = union de los cinco. Por eso en legacy TODOS los roles
leen `/targets`; solo admin/gerente escriben.

## 3. Roles modernos canónicos

Definidos en `modern/apps/api/src/auth/jwt.ts:44`:

```ts
export type UserRole = 'admin' | 'vendedor' | 'reader' | 'vde';
```

Total: 4 roles. No existen `gerente`, `viewer`, `interno` como valores de
claim; se mergean por contrato de bussiness.

## 4. Mapeo canónico legacy → modern

| Rol legacy  | Rol modern equivalente | Permisos ESCRITURA           | Permisos LECTURA          |
|-------------|------------------------|------------------------------|---------------------------|
| `admin`     | `admin`                | full (todos los endpoints)   | full                      |
| `gerente`   | `admin` (merge)        | full (equiv isAdminOrGerente)| full                      |
| `viewer`    | `reader`               | NINGUNO (read-only)          | `isReader()` equiv        |
| `interno`   | `vendedor` (merge)     | vendor-scoped limitado       | `isReader()` equiv        |
| `vendedor`  | `vendedor`             | vendor-scoped                | solo lo propio + `isReader`|

Notas:
- `vde` modern no tiene equivalente directo legacy; corresponde al rol
  "VDE soporte" que en legacy se cubre con `interno` + `sap_vendors` map
  (Pachi/Naba pattern). Para permisos de lectura global comparte con
  `reader`; para escrituras es vendor-scoped como `vendedor`.
- `apoyo`/`operaciones` mencionados en R21 son perfiles organizacionales,
  no roles técnicos. Ambos mapean a `role='reader'` en el claim JWT.

## 5. Grid de permisos por endpoint administrativo

Legenda: `✓` permitido · `✗` denegado · `~` vendor-scoped (solo su clave).

### 5.1 /targets

| Operación          | admin | gerente | viewer | interno | vendedor | vde    |
|--------------------|-------|---------|--------|---------|----------|--------|
| GET /targets       | ✓     | ✓       | ✓      | ✓       | ~        | ~      |
| POST /targets      | ✓     | ✓       | ✗      | ✗       | ✗        | ✗      |
| PUT /targets/:v/:y/:m| ✓   | ✓       | ✗      | ✗       | ✗        | ✗      |
| DELETE /targets/:v/:y/:m| ✓| ✓       | ✗      | ✗       | ✗        | ✗      |
| GET /target-altas  | ✓     | ✓       | ✗      | ✓       | ~        | ~      |
| PUT /target-altas  | ✓     | ✓       | ✗      | ✓       | ~        | ~      |

**Base legacy** (firestore.rules:817-821):
```
match /targets/{docId} {
  allow read: if isReader();
  allow create, update: if isAdminOrGerente();
  allow delete: if isAdminOrGerente();
}
```

### 5.2 Otros administrativos auditados

| Endpoint                       | admin | gerente | viewer | interno | vendedor | Legacy source                            |
|--------------------------------|-------|---------|--------|---------|----------|------------------------------------------|
| POST /usuarios                 | ✓     | ✓*      | ✗      | ✗       | ✗        | `/roles/{uid}` write isAdmin             |
| PUT /usuarios/:uid             | ✓     | ✓*      | ✗      | ✗       | ✗        | idem                                     |
| POST /vendedores (admin area)  | ✓     | ✗       | ✗      | ✗       | ✗        | `isAdmin()` estricto                     |
| POST /buyer/:cardCode          | ✓     | ✗       | ✗      | ✗       | ✗        | CF-only (admin SDK)                      |
| POST /tx/repartos              | ✓     | ✗       | ✗      | ✗       | ✗        | admin-only legacy                        |
| POST /tx/asig/assign           | ✓     | ✗       | ✗      | ✗       | ✗        | admin-only legacy                        |
| POST /forecast                 | ✓     | ✗       | ✗      | ✗       | ✗        | `isMariano()` estricto (admin canon)     |

`*` En modern, gerente se representa como `role='admin'` JWT. El usuario
   legacy con role=gerente recibe custom claim role=admin al autenticarse
   (equivalencia funcional; documentado en `R21_MATRIZ_PARIDAD_RECONCILIADA.md`).

## 6. Discrepancias explícitas (R21 → R22 §7)

### D1 — `apoyo`/`operaciones` NO existen en legacy

**Legacy**: solo `admin/gerente/viewer/interno/vendedor` declarados en
`firestore.rules`.

**Modern**: `apoyo` y `operaciones` son perfiles organizacionales que al
provisionarse reciben `role='reader'` (equiv viewer legacy).

**Acción**: ambos comparten exactamente los permisos de `viewer`. Las
pruebas verifican que `apoyo === operaciones === viewer` en todo endpoint.

### D2 — `gerente` NO existe como role claim modern

**Legacy**: `role=='gerente'` activa `isGerente()`.

**Modern**: `gerente` se mergea a `admin` en el claim JWT.
`isAdminOrGerente()` legacy → `role=='admin'` modern.

**Acción**: mapping explícito en custom claims al provisionar. Ninguna
pérdida funcional.

### D3 — Hallazgo H1 (R21) corregido en R22 Frente C

**Síntoma pre-R22**: `reader` (apoyo/operaciones) podía `POST /targets`
y recibía `201 Created`. Legacy exige `isAdminOrGerente()` (admin/gerente
only).

**Causa raíz**: en `modern/apps/api/src/routes/targets.ts:39-40` el
middleware `use` general permitía `['admin', 'reader', 'vendedor', 'vde']`
para todos los verbos. El handler `POST` solo verificaba vendor-scope
para `vendedor`/`vde`; `reader` pasaba el guard y escribía.

**Fix R22**: constante `TARGETS_WRITE_ROLES = ['admin']` aplicada como
`requireRole` adicional en POST/PUT/DELETE. El middleware `use` general
mantiene `TARGETS_READ_ROLES = ['admin', 'reader', 'vendedor', 'vde']`
para GETs. Resultado: `reader` ahora recibe `403 role_not_allowed`.

### D4 — `interno` ≠ `vendedor` en legacy pero se mergean en modern

**Legacy**: `isInterno()` puede read de más colecciones que `isVendor()`
(ej. `sap_items_bike_raw`); vendor scope comparte key.

**Modern**: ambos mapean a `role='vendedor'`. La diferencia se cubre
server-side con `sap_vendors` + `pachi-restrictions.js` (ya migrado).

**Riesgo**: bajo. El modern canon es más restrictivo (write).

## 7. Verificación

Tests pos+neg por rol: `modern/apps/api/__tests__/behavior/rbac-targets-pos-neg.behavior.test.ts`.
Persistencia SQL: `modern/apps/api/__tests__/behavior/targets-persist-sql.behavior.test.ts`.
UI gating + API gateing: `modern/apps/web/__tests__/e2e/rbac-ui-targets.spec.ts`.
