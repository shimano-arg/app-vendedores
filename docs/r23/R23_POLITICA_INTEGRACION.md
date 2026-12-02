# R23 Frente D §9.5 — Política de integración (reglas completas)

Esta política rige qué PRs pueden mergearse a `main`. Complementa al ruleset (que mecaniza required checks) con criterios humanos de aplicación universal.

## 1. Required ruleset checks (mecánica)

El ruleset `Protect main` (ID `17562241`) exige `success` en 5 checks (R23 Frente D):

- `test`
- `security-tests`
- `e2e-tests`
- `functions-with-emulator`
- `modern-ci-aggregator`

Si cualquiera no está en `success` (o `skipped` self-declared), el merge no procede. Admin bypass está bloqueado por el hook anti-admin (R23 §9.3) y auditado por `anti-admin-merge-detector.yml`.

## 2. Reglas adicionales (humanas)

### 2.1. TODOS los controles aplicables deben estar aprobados

No basta con los 4 required históricos. Si el PR activa (por path-filter):

- `pg-assertions` / `pg-sap-outbox`
- `Playwright full (navigation + API-backed)`
- `Integration Hono + PG 16 (R14 §7)`
- `Security audit (modern/)`
- `F8 E2E Aggregator`
- `Documentation safety`

cada uno DEBE estar `success` o `skipped` self-declared. `modern-ci-aggregator` fail-closed lo refuerza, pero el revisor humano también lo verifica.

### 2.2. No integrar con Playwright full fallido

Aunque el PR arregle otra cosa, si Playwright navigation + API-backed falla, no se mergea sin:

- Un fix dedicado, O
- Documentación explícita de "test flaky conocido, tracking issue #XXXX" con approval de release-manager.

### 2.3. PRs con tests pre-existentes fallidos

Si el PR arrastra fallos de tests pre-existentes (no introducidos por este PR):

- NO se mergea hasta resolver el problema upstream, O
- Demostrar formalmente que el test NO es aplicable al cambio (ej. test de un componente retirado) + evidencia en el PR body.

Práctica: los tests pre-existentes fallidos deben tener issue abierto o PR separado que los corrija primero.

### 2.4. Verificar cada PR sobre su SHA correspondiente

No validar status de un PR usando runs de otro SHA (ej. HEAD del branch tras un rebase/force-push remoto). El aggregator ya filtra por `commits/$SHA/check-runs`. El revisor humano verifica que el `head_sha` del PR coincide con los checks que consultó.

## 3. Defensa en profundidad

| Capa                                      | Previene                                          | Owner             |
|-------------------------------------------|---------------------------------------------------|-------------------|
| Ruleset required checks                   | Merge sin checks verdes                           | GitHub            |
| `modern-ci-aggregator` fail-closed        | Missing/stale/cancelled aceptados como OK         | GitHub Actions    |
| Hook Claude Code `no-admin-merge.mjs`     | Admin bypass CLI desde IA                         | Operador local    |
| `anti-admin-pre-merge-barrier.yml`        | Labels / markers / commit-msg indicando bypass    | GitHub Actions    |
| `anti-admin-merge-detector.yml`           | Audit post-merge si pasó un admin bypass          | GitHub Actions    |
| Este doc (política humana)                | Falsos positivos de skip, cherry-picking parcial  | Release-manager   |

Ninguna capa sola es suficiente. Perder una no debe permitir bypass.

## 4. Casos tratados explícitamente

### 4.1. Dependabot PRs

- Deben pasar los mismos required checks.
- Para targets `development` scope (p. ej. vitest devDep), evaluar trade-off: R22 Frente F pin vitest 3.2.7 es aceptable (bloqueo técnico upstream `ERR_PACKAGE_IMPORT_NOT_DEFINED` con vitest 4.x/5.x). Documentar en PR body si se rechaza un upgrade.

### 4.2. Hotfixes de producción

- NO hay path "emergency merge" que bypassee el ruleset.
- Si un hotfix urge, el camino es: PR normal + prioridad de CI + revisor humano disponible, no admin merge.
- Si el runner de GitHub Actions está down, esperar restauración. Las alertas del aggregator son parte del proceso de recovery, no excusa para bypassear.

### 4.3. Reverts

- Un revert es un PR normal, sujeto a los mismos checks.
- Si el revert es a un commit que NO pasaba checks (ej. commit anterior a R22 Frente D cuando había grace-period), se re-ejecutan los checks sobre el new SHA post-revert.

## 5. Escalamiento

Operador que crea que un check debería ser skipped pero el aggregator lo trata como aplicable: abrir issue en `.github/CODEOWNERS` path-triage, NO reconfigurar aggregator a la fuerza.

Si el aggregator está mal configurado (false positive de missing), el fix es un PR al aggregator + review + required check verde propio. No se puede autorregular.

## 6. Trazabilidad

Todo merge a main deja trace en:

- GitHub ruleset enforcement logs (visible al admin repo).
- `anti-admin-merge-detector.yml` abre issue si detecta bypass.
- Hook Claude Code: logs en `~/.claude/logs/hooks.log` (30 días, local al operador).
- Git history: commit author / committer / signed-off (si GPG sign activo).
