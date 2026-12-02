# R23 Frente D §11 — Limpieza integral

Baseline: `main@4414a4bd`. Alcance: retiro de dependencias innecesarias, código muerto, redundancias demostradas.

## 1. Retirado en este PR

### 1.1. Manifests de archive/ (`archive/*/package.json`)

| Archivo                                             | Acción  | Motivo                                                                                     |
|-----------------------------------------------------|---------|--------------------------------------------------------------------------------------------|
| `archive/backend-new-20261202/package.json`         | git rm  | Dependabot scan source. Componente retirado R22 Frente F, sin CI, sin consumers.           |
| `archive/frontend-new-20261202/package.json`        | git rm  | Idem.                                                                                      |

**Verificación R23 §11.1:**

- **Imports / referencias:** 0. Los archivos archive/*/src/** son históricos, no se importan desde modern/ ni desde el repo legacy. Grep `from "../archive"` / `require('archive/')` -> 0 hits.
- **Workflows / deploys:** 0. `grep -r archive/ .github/workflows/` -> 0 hits. No deploys los usan.
- **Scripts / docs operativas:** `scripts/retire-obsolete-components.sh` del R22 Frente F los lista como retirados.
- **Dependencias externas:** sólo pnpm-lock del propio archive, que removemos con el package.json.
- **Consumidores:** confirmados 0 por R22 Frente F audit.
- **Configuraciones / integraciones:** ninguna CI/CD apunta a archive/.

### 1.2. NO retirado (conservador)

Por R23 §11.2 restricciones y ante ausencia de evidencia de desuso total, se **preserva**:

| Elemento                                              | Motivo                                                                                   |
|-------------------------------------------------------|------------------------------------------------------------------------------------------|
| `archive/*/src/**` (fuentes de componentes retirados) | Audit history + posible re-habilitación. Git log preservado.                             |
| `archive/*/tests/**`                                   | Idem.                                                                                    |
| `archive/*/vitest.config.*` / `biome.json`            | No son scan-magnets de Dependabot (no mapean a package manifest).                        |
| `.github/workflows/probe-*.yml` (5 workflows)         | Diagnostic SAP (probe-app-user, probe-max-discount, probe-sap-*, probe-setup-fechas). Todos `workflow_dispatch` only, último run 2026-08/09. R23 §11.2 protege diagnósticos SAP. |
| `.github/workflows/sync-*.yml`                        | Scheduled vigentes (SAP, BigQuery, Firestore sync). R23 §11.2 los protege.               |
| `.github/workflows/send-*.yml`                        | Scheduled de reportes (vigentes).                                                        |
| `.github/workflows/reclamos-*.yml`                    | App Reclamos activo (R23 §11.2 protege).                                                  |
| `legacy/` productivo                                  | Fuera de alcance Frente D.                                                               |

### 1.3. Componentes protegidos (NO tocar — R23 §11.2)

| Área                                | Acción R23 Frente D |
|-------------------------------------|---------------------|
| Legacy productivo                   | NO tocar            |
| SAP (`modern/apps/api/src/sap/**`)  | NO tocar            |
| BigQuery (sync workflows + queries) | NO tocar            |
| WhatsApp bot                        | NO tocar            |
| App Reclamos (`apps/app-reclamos`)  | NO tocar            |
| Funciones scheduled vigentes        | NO tocar            |
| `stock.json` + consumidores         | NO tocar            |

Verificación: `git diff --stat main...HEAD` muestra solamente `.claude/`, `archive/`, `docs/r23/`. Cero touch a los áreas protegidas.

## 2. Verificación previa (checklist R23 §11.1)

| Item                              | Hecho | Hallazgos                                                              |
|-----------------------------------|-------|------------------------------------------------------------------------|
| Imports / referencias             | ✅     | 0 hits grep en modern/ + legacy raíz.                                   |
| Workflows / deploys               | ✅     | 0 workflows refieren archive/*/package.json.                            |
| Scripts / docs operativas         | ✅     | `scripts/retire-obsolete-components.sh` lo documenta como retirado.    |
| Dependencias externas             | ✅     | Removidas con el manifest. Lockfile tampoco existía en archive/.       |
| Consumidores                      | ✅     | Audit R22 Frente F ya lo verificó.                                     |
| Configuraciones / integraciones   | ✅     | Firebase.json, playwright.config, vitest.config NO referencian archive/. |

## 3. Preservación Git

Toda historia preservada:

```bash
# Recuperar manifest si se re-habilita archive/*
git log --follow -- archive/backend-new-20261202/package.json
git log --follow -- archive/frontend-new-20261202/package.json
```

El retiro es `git rm`, no `git rm --cached` ni `git filter-branch`. Historial íntegro.

## 4. Artefactos locales removidos (no versionados)

- `C:/Users/shimano.sandbox/Desktop/APP VENDEDORES/modern/tmp_alert_report.cjs` (helper análisis dependabot).
- `C:/Users/shimano.sandbox/Desktop/APP VENDEDORES/modern/tmp_ruleset_put.cjs` (builder payload ruleset).

Ambos se autoremovieron durante la sesión. No afectan al PR (nunca staged).

## 5. Side effect positivo esperado

Tras el merge:

- Dependabot ejecuta scan y NO re-abre #355-#371 porque los manifests no existen.
- Aunque re-abra (edge-case), siguen dismissed con `not_used`.
- 17 alertas open -> 0 archive open permanentemente.
- 9 vitest medium (modern/*) continúan open — documentados como aceptable trade-off R23 §10.2.
