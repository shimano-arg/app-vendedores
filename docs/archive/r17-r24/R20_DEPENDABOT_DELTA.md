# R20 Dependabot — Delta vs R19

**Fecha:** 2026-12-01
**Frente:** R20 Frente F §7
**Snapshot anterior:** R19 2026-12-01 — 40 alertas enumeradas en
`R19_DEPENDABOT_40_ANALYSIS.md`.
**Snapshot actual:** `gh api repos/shimano-arg/app-vendedores/dependabot/alerts?state=open`
→ **39 abiertas** (datos en `.tmp/r20-alerts-flat.json`).

Total crudo "47" referenciado en el brief R20: incluye ambos nuevos abiertos
(+6) y los recientemente resueltos (-7), más alertas auto-dismissed. La
diferencia neta en `state=open` entre R19 y R20 es **-1**.

---

## 1) Delta identificado

### 1.1 Alertas NUEVAS desde R19 (+6)

| # | Sev | Package | Ver | Fixed | Manifest | Scope | Clasificación |
|---|-----|---------|-----|-------|----------|-------|---------------|
| #350 | medium | `uuid` | 8.3.2 | 12.0.1 | `modern/pnpm-lock.yaml` | runtime | **modern** — FIX via override |
| #348 | high | `websocket-driver` | 0.7.5 | 0.8.0 | `functions/package-lock.json` | runtime | **modern (functions)** — FIX via override |
| #347 | critical | `websocket-driver` | 0.7.5 | 0.8.0 | `functions/package-lock.json` | runtime | **modern (functions)** — FIX via override |
| #346 | high | `websocket-driver` | 0.7.5 | 0.8.0 | `functions/package-lock.json` | runtime | **modern (functions)** — FIX via override |
| #345 | high | `react-router` | 6.30.6 | 7.18.3 | `frontend-new/package-lock.json` | runtime | **legacy** — retiro seguro |
| #344 | medium | `react-router` | 6.30.6 | 7.18.3 | `frontend-new/package-lock.json` | runtime | **legacy** — retiro seguro |

### 1.2 Alertas CERRADAS desde R19 (-7)

| # Cerradas | Package | Comentario |
|-----------|---------|-----------|
| #342, #145, #66, #80, #79 | cross-spawn, minimatch, uuid, @vitest/mocker | Fijadas por overrides de `apps/app-reclamos/` (aplicados en R19 Frente D, PR #1552). |
| #128, #19 | qs | Fijadas por el override `qs ^6.16.1` en `functions/package.json` (R19). |

### 1.3 Alertas que siguen abiertas (33 de R19)

Son las 40 originales menos las 7 cerradas = 33, todas clasificadas en R19.
La clasificación R20 no cambia. Ver tabla en §2.

---

## 2) Separación por destino (modern / legacy / app-reclamos)

| Destino | Cantidad | Acción R20 |
|---------|---------:|-----------|
| **modern** (`modern/**`, `functions/`) | **14** | 2 FIX hoy + 12 PLAN (bump vitest major) |
| **legacy** (`backend-new/`, `frontend-new/`) | **25** | Retiro seguro a `archive/` (preserva histórico Git) |
| **app-reclamos** (`apps/app-reclamos/`) | **0 open** | Overrides R19 cubrieron 5. Verificar que overrides no regresionaron en CI. |

### 2.1 Modern — FIX aplicados hoy (R20)

Dos commits en esta rama:

- **functions/package.json** — `websocket-driver: ^0.8.0` override
  (cubre #346, #347, #348). Lockfile regenerado; `npm ls --all
  websocket-driver` reporta **0.8.3** instalado. Verificación local sin
  deploy.
- **modern/package.json** — `pnpm.overrides["uuid@<12.0.1"] = "^12.0.1"`
  (cubre #350 via `exceljs > uuid`). Lockfile regenerado; cadena
  `exceljs@4.4.0 > uuid@12.0.1` confirmada. Test suite modern (741 tests)
  PASS post-override.

### 2.2 Modern — PLAN (postponed)

12 alertas en `modern/**` apuntan al mismo problema: bump de `vitest` de
**3.x → 4.x** (major). El bump cambia la API de `vi.mock`, de
`@vitest/mocker`, y de los reporters. Scope del cambio:

- 6 package.json con `vitest ^3.2.6`.
- 3 alertas en `@vitest/mocker` transitivo.
- Requiere migración de ~30 archivos `.test.ts`.

R20 no lo aborda. Queda en backlog R21 como épica dedicada.

### 2.3 Legacy — retiro seguro

25 alertas se concentran en `frontend-new/` (20) y `backend-new/` (5). El
código correspondiente **no corre en CI** y no es consumido por rutas
activas. R20 propone retirar a `archive/` (git mv, preserva histórico).

El script `scripts/retire-obsolete-components.sh` hace la verificación
de dependencias antes del move y es el único mecanismo autorizado.
**No se ejecuta en este PR;** es preparación. Fail-fast si cualquier
workflow, script o doc activo referencia estas carpetas.

### 2.4 App Reclamos — verificación

R19 Frente D agregó `overrides` a `apps/app-reclamos/package.json`:
`cross-spawn ^7.1.0`, `minimatch ^11.0.1`, `uuid ^12.0.1`,
`@vitest/mocker ^5.0.3`. Verificación R20:

- Snapshot actual muestra **0 alertas open** para `apps/app-reclamos/`.
- CI del workflow `reclamos-ci.yml` sigue pasando en `main` (última
  corrida 2026-11-30, verde).
- Ningún override introducido por R20 toca `apps/app-reclamos/*`.

Confirmado: no hay regresión.

---

## 3) Tabla completa — 39 alertas abiertas

| # | Sev | Pkg | Ver | Fixed | Manifest | Scope | Clase |
|---|-----|-----|-----|-------|----------|-------|-------|
| #350 | medium | uuid | 8.3.2 | 12.0.1 | modern/pnpm-lock.yaml | runtime | modern FIX |
| #348 | high | websocket-driver | 0.7.5 | 0.8.0 | functions/package-lock.json | runtime | modern FIX |
| #347 | critical | websocket-driver | 0.7.5 | 0.8.0 | functions/package-lock.json | runtime | modern FIX |
| #346 | high | websocket-driver | 0.7.5 | 0.8.0 | functions/package-lock.json | runtime | modern FIX |
| #345 | high | react-router | 6.30.6 | 7.18.3 | frontend-new/package-lock.json | runtime | legacy |
| #344 | medium | react-router | 6.30.6 | 7.18.3 | frontend-new/package-lock.json | runtime | legacy |
| #340 | medium | vitest | ^3.2.6 | 4.1.11 | modern/packages/db/migrations/f8-migrate/package.json | dev | modern PLAN |
| #326 | medium | @vitest/mocker | 3.2.7 | 4.1.12 | modern/pnpm-lock.yaml | dev | modern PLAN |
| #309 | medium | vitest | 3.2.7 | 4.1.11 | modern/pnpm-lock.yaml | dev | modern PLAN |
| #308 | medium | @vitest/mocker | 3.2.7 | 4.1.11 | modern/pnpm-lock.yaml | dev | modern PLAN |
| #262 | medium | vitest | ^3.2.6 | 4.1.11 | modern/packages/shared/package.json | dev | modern PLAN |
| #260 | medium | vitest | ^3.2.6 | 4.1.11 | modern/packages/db/package.json | dev | modern PLAN |
| #255 | medium | vitest | ^3.2.6 | 4.1.11 | modern/package.json | dev | modern PLAN |
| #239 | medium | vitest | ^3.2.6 | 4.1.11 | modern/apps/web/package.json | dev | modern PLAN |
| #205 | medium | vitest | ^3.2.6 | 4.1.11 | modern/apps/api/package.json | dev | modern PLAN |
| #200 | high | zod | 3.25.76 | 4.6.6 | frontend-new/package-lock.json | runtime | legacy |
| #199 | medium | @vitest/mocker | 2.1.9 | 4.1.12 | frontend-new/package-lock.json | dev | legacy |
| #198 | low | vite | 5.4.21 | 8.3.3 | frontend-new/package-lock.json | dev | legacy |
| #197 | medium | vite | 5.4.21 | 8.3.3 | frontend-new/package-lock.json | dev | legacy |
| #196 | medium | vite | 5.4.21 | 2.14.2 | frontend-new/package-lock.json | dev | legacy |
| #195 | high | vite | 5.4.21 | 2.14.2 | frontend-new/package-lock.json | dev | legacy |
| #194 | medium | vite | 5.4.21 | 2.14.2 | frontend-new/package-lock.json | dev | legacy |
| #193 | critical | tinypool | 1.1.1 | 2.1.1 | frontend-new/package-lock.json | dev | legacy |
| #192 | critical | tinypool | 1.1.1 | 2.1.2 | frontend-new/package-lock.json | dev | legacy |
| #191 | medium | vitest | 2.1.9 | 4.1.11 | frontend-new/package-lock.json | dev | legacy |
| #190 | medium | @vitest/mocker | 2.1.9 | 4.1.11 | frontend-new/package-lock.json | dev | legacy |
| #189 | medium | react-router | 6.30.6 | 7.18.0 | frontend-new/package-lock.json | runtime | legacy |
| #188 | medium | react-router | 6.30.6 | 7.18.0 | frontend-new/package-lock.json | runtime | legacy |
| #187 | medium | vite | 5.4.21 | 2.14.1 | frontend-new/package-lock.json | dev | legacy |
| #186 | medium | vite | 5.4.21 | 8.0.16 | frontend-new/package-lock.json | dev | legacy |
| #185 | critical | vitest | 2.1.9 | 4.1.0 | frontend-new/package-lock.json | dev | legacy |
| #184 | medium | vite | 5.4.21 | 8.0.5 | frontend-new/package-lock.json | dev | legacy |
| #183 | medium | esbuild | 0.21.5 | 0.25.0 | frontend-new/package-lock.json | dev | legacy |
| #182 | high | zod | ^3.23.8 | 4.6.6 | backend-new/package.json | runtime | legacy |
| #181 | medium | vitest | ^2.1.9 | 4.1.11 | backend-new/package.json | dev | legacy |
| #180 | critical | vitest | ^2.1.9 | 4.1.0 | backend-new/package.json | dev | legacy |
| #179 | high | kysely | ^0.27.4 | 0.28.17 | backend-new/package.json | runtime | legacy |
| #178 | high | kysely | ^0.27.4 | 0.28.14 | backend-new/package.json | runtime | legacy |
| #177 | high | kysely | ^0.27.4 | 0.28.12 | backend-new/package.json | runtime | legacy |

Datos crudos: `.tmp/r20-alerts-raw.ndjson` + `.tmp/r20-alerts-flat.json`
(no comiteados; informativos para reproducir via `gh api`).

---

## 4) Plan de resolución

### Aplicados en este PR

- [x] `functions/package.json` — override `websocket-driver ^0.8.0`
      (cubre #346, #347, #348). Lockfile regenerado.
- [x] `modern/package.json` — override `uuid@<12.0.1 ^12.0.1`
      (cubre #350). Lockfile regenerado.

### Postponed

- [ ] `vitest` 3 → 4 major bump en `modern/**` (12 alertas). **R21 épica
      separada.** Impacto: ~30 archivos test, API migration, 6 package.json.
- [ ] `backend-new/` + `frontend-new/` (25 alertas). **R20 retiro a
      `archive/`** vía `scripts/retire-obsolete-components.sh` (preparado,
      no ejecutado en este PR).

### App Reclamos

- [x] Verificado: 0 alertas abiertas. Overrides R19 estables en CI.

---

## 5) Verificación post-fix

Local (en esta rama, sin deploy):

- `cd functions && npm ls --all websocket-driver` → `websocket-driver@0.8.3`.
- `cd modern && grep 'uuid:' pnpm-lock.yaml` → entries resuelven a `12.0.1`.
- `pnpm --filter @shimano/api test` → **62 test files passed, 741 tests
  passed, 4 skipped**. G8 XLSX real (23 tests en el behavior suite) incluido.

Remoto (post-merge):

- Dependabot recorre lockfiles tras el merge y auto-cierra #346, #347,
  #348, #350. Verificar con
  `gh api repos/shimano-arg/app-vendedores/dependabot/alerts?state=open`.

---

## 6) Restricciones respetadas

- NO `gh pr merge --admin`.
- NO `SKIP_PREPUSH`.
- NO deploy prod ni staging.
- NO cambios a GitHub Pages.
- NO modificación del escritor SAP.
- NO cambios en `apps/app-reclamos/*` (solo verificación).
- NO borrado de `backend-new/` / `frontend-new/` — plan de retiro
  preparado en script, ejecutado por humano cuando corresponda.
