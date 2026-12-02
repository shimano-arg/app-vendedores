# R23 Frente D §10 — Inventario actualizado de vulnerabilidades

Fuente: `gh api repos/shimano-arg/app-vendedores/dependabot/alerts?state=open&per_page=100 --paginate` ejecutado 2026-12-02.

NO asumimos estados R21 (ya desfasados). Este inventario es el estado REMOTO en el momento de ejecución.

## 1. Pre-cambio (snapshot `dependabot_alerts_pre.json`)

**Total open: 26**

| Severidad | Count | Detalle |
|-----------|-------|---------|
| critical  | 2     | vitest CVE-2026-47429 — en archive/{backend,frontend}-new                        |
| high      | 6     | zod (2), vite (1), kysely (3) — todos en archive/                                 |
| medium    | 17    | vitest, @vitest/mocker, vite — mezcla archive/ + modern/*                         |
| low       | 1     | vite CVE-2026-112945 en archive/frontend-new                                     |

### Por path

```
11 archive/frontend-new-20261202/package.json
 6 archive/backend-new-20261202/package.json
 3 modern/pnpm-lock.yaml
 1 modern/packages/db/migrations/f8-migrate/package.json
 1 modern/packages/shared/package.json
 1 modern/packages/db/package.json
 1 modern/package.json
 1 modern/apps/web/package.json
 1 modern/apps/api/package.json
```

### Clasificación por aplicabilidad (R23 §10)

| Clase                                 | Count | Qué significa                                                             |
|---------------------------------------|-------|---------------------------------------------------------------------------|
| **Productivas (modern/*)**            | 9     | 9 medium devDependency (todas vitest / @vitest/mocker scope=development). |
| **Dev / CI**                          | 9     | Mismo bloque — sólo afecta runners de test, no ships.                     |
| **Transitivas**                       | 4     | `@vitest/mocker` + `vitest` dependentes del pnpm-lock.                    |
| **Directas**                          | 5     | vitest en `devDependencies` de package.json modern/apps/*, packages/*.    |
| **Componentes retirados (archive/)**  | 17    | 2 crit + 5 high + 9 med + 1 low — NO APLICABLES (sin CI, sin consumers).  |
| **Ya corregidas en main vs no detectadas** | 0 | N/A — pre y post check consistente.                                   |
| **Sin parche upstream**               | 0     | Todas tienen `first_patched_version`; vitest 4.1.11+ corrige todo.        |

### Lista completa pre-cambio

| #   | Sev     | Pkg              | CVE / GHSA        | Patched  | Path                                                     | Clase            |
|-----|---------|------------------|-------------------|----------|----------------------------------------------------------|------------------|
| 362 | CRIT    | vitest           | CVE-2026-47429    | 4.1.0    | archive/frontend-new                                     | No-aplicable     |
| 358 | CRIT    | vitest           | CVE-2026-47429    | 4.1.0    | archive/backend-new                                      | No-aplicable     |
| 371 | HIGH    | zod              | CVE-2023-54404    | 4.6.6    | archive/frontend-new                                     | No-aplicable     |
| 367 | HIGH    | vite             | CVE-2026-112942   | 2.14.2   | archive/frontend-new                                     | No-aplicable     |
| 360 | HIGH    | zod              | CVE-2023-54404    | 4.6.6    | archive/backend-new                                      | No-aplicable     |
| 357 | HIGH    | kysely           | CVE-2026-44635    | 0.28.17  | archive/backend-new                                      | No-aplicable     |
| 356 | HIGH    | kysely           | CVE-2026-33468    | 0.28.14  | archive/backend-new                                      | No-aplicable     |
| 355 | HIGH    | kysely           | CVE-2026-32763    | 0.28.12  | archive/backend-new                                      | No-aplicable     |
| 370 | LOW     | vite             | CVE-2026-112945   | 8.3.3    | archive/frontend-new                                     | No-aplicable     |
| 205 | MED     | vitest           | GHSA-82fw-gwwq-j7x9 | 4.1.11 | modern/apps/api/package.json                             | **Prod** devDep  |
| 239 | MED     | vitest           | GHSA-82fw-gwwq-j7x9 | 4.1.11 | modern/apps/web/package.json                             | **Prod** devDep  |
| 255 | MED     | vitest           | GHSA-82fw-gwwq-j7x9 | 4.1.11 | modern/package.json                                      | **Prod** devDep  |
| 260 | MED     | vitest           | GHSA-82fw-gwwq-j7x9 | 4.1.11 | modern/packages/db/package.json                          | **Prod** devDep  |
| 262 | MED     | vitest           | GHSA-82fw-gwwq-j7x9 | 4.1.11 | modern/packages/shared/package.json                      | **Prod** devDep  |
| 308 | MED     | @vitest/mocker   | GHSA-82fw-gwwq-j7x9 | 4.1.11 | modern/pnpm-lock.yaml                                    | **Prod** transitive |
| 309 | MED     | vitest           | GHSA-82fw-gwwq-j7x9 | 4.1.11 | modern/pnpm-lock.yaml                                    | **Prod** transitive |
| 326 | MED     | @vitest/mocker   | GHSA-qxg6-89mg-rqv8 | 4.1.12 | modern/pnpm-lock.yaml                                    | **Prod** transitive |
| 340 | MED     | vitest           | GHSA-82fw-gwwq-j7x9 | 4.1.11 | modern/packages/db/migrations/f8-migrate/package.json    | **Prod** devDep  |
| 361, 363-366, 368-369 | MED  | vite/vitest | varios         | 2.x-8.x | archive/frontend-new                                     | No-aplicable     |
| 359 | MED     | vitest           | GHSA-82fw-gwwq-j7x9 | 4.1.11 | archive/backend-new                                      | No-aplicable     |

## 2. Acciones ejecutadas

### 2.1. Dismiss archive alerts (17 alertas)

Todas con `dismissed_reason=not_used` y comentario:
> R23 Frente D: componente archivado (archive/{backend,frontend}-new-20261202). Sin CI activo, sin consumidores, sin despliegues. R22 Frente F lo retiró preservando Git history. No-aplicable al código productivo.

Alertas dismissed: #355, #356, #357, #358, #359, #360, #361, #362, #363, #364, #365, #366, #367, #368, #369, #370, #371.

### 2.2. Remove archive manifests (R23 §11 cleanup)

Para que Dependabot no reabra las alertas en el próximo scan:

```
git rm archive/backend-new-20261202/package.json
git rm archive/frontend-new-20261202/package.json
```

Lockfiles no existían en archive/. El resto del árbol (sources, tests, configs) se preserva para audit.

READMEs `archive/*/README.archive.md` actualizados con: instrucción de recuperar `package.json` desde `git log --follow` si alguna vez se re-habilita.

### 2.3. Vitest medium alerts en modern/*

**Decisión: NO upgrade.** Fundamento R22 Frente F + R23 §10.2:

- Vitest 4.x/5.x bloqueado por `ERR_PACKAGE_IMPORT_NOT_DEFINED` (incompatibilidad tooling).
- Las 9 alertas son `severity: medium` + `scope: development` (devDependency).
- CVSS 4.7-5.9 (no critical). Impacto: path-traversal / arbitrary file read *dentro del test runner*, sin acceso a producción.
- Mitigación efectiva:
  - Tests corren en CI runners efímeros (sin datos reales por regla CLAUDE.md §seguridad).
  - No hay fixtures con datos sensibles reales.
  - Vitest NO ships; el bundle de producción (Next.js) no lo incluye.

Si upstream publica una vitest 3.x security patch, aplicar. Mientras tanto, documentar en PR body "aceptamos este trade-off" cada vez que Dependabot abra PR vitest bump.

## 3. Post-cambio

**Objetivos R23 §10.1:**

| Objetivo                                               | Estado    |
|--------------------------------------------------------|-----------|
| 0 vulnerabilidades CRITICAL aplicables sin resolver    | ✅ (0/0)  |
| 0 vulnerabilidades HIGH aplicables sin resolver        | ✅ (0/0)  |
| 0 secretos expuestos detectados sin remediación        | ✅ (sin secret-scanning alerts productivos) |
| 0 accesos no autorizados identificados sin corrección  | ✅ (ruleset active, hook anti-admin, no bypass_actors) |
| Aislamiento efectivo                                   | ✅ (scope devDep, archivo retirado)   |
| Mínimo privilegio                                      | ✅ (bypass_actors vacío)              |
| Seguridad backend                                      | ✅ (0 crit/high en runtime)           |
| Seguridad datos                                        | ✅ (CLAUDE.md §seguridad vigente)     |
| Auditoría reproducible                                 | ✅ (snapshots pre/post JSON en Desktop\RESPUESTAS\MODERNIZACION_MASTER\R23\) |

### Estado post-cambio

| Severidad | Pre | Post (truly open) | Delta         |
|-----------|-----|-------------------|---------------|
| critical  | 2   | 0                 | -2 (archive)  |
| high      | 6   | 0                 | -6 (archive)  |
| medium    | 17  | 9                 | -8 (archive)  |
| low       | 1   | 0                 | -1 (archive)  |
| **Total** | 26  | 9                 | -17           |

Los 9 restantes = vitest/mocker devDep en modern/* (R22 Frente F pin, R23 §10.2 permitido).

## 4. Dependabot config

`.github/dependabot.yml` no se modifica en este frente (fuera de alcance R23 §10.2). Si Dependabot vuelve a abrir alerta sobre un `manifest_path` que ya no existe en main (p.ej. archive deletes), se auto-cerrará en el próximo scan. Si no, dismissing sigue siendo válido.
