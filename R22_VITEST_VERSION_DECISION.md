# R22 Vitest — Decisión de versión estable y pin

**Fecha:** 2026-12-02
**Frente:** R22 Frente F §1
**Decisión:** **MANTENER vitest 3.2.7, PIN EXACTO** en todos los workspaces de `modern/`. Re-evaluar cuando `vitest-dev/vitest` cierre el bug upstream de `ERR_PACKAGE_IMPORT_NOT_DEFINED` con pnpm symlinks + Node 24.

---

## 1) Opciones evaluadas (empíricas)

Instaladas y probadas contra `pnpm --filter @shimano/db test` con el monorepo real.

| Opción | Versión | Resultado | Notas |
|--------|---------|-----------|-------|
| vitest@latest | 5.1.2 | **FALLA** | `ERR_PACKAGE_IMPORT_NOT_DEFINED: "#module-evaluator" is not defined` |
| vitest@4 patch | 4.1.12 | **FALLA** | Mismo error `#module-evaluator` |
| vitest 3.x LTS | 3.2.7 | **PASA** | Suite completa verde |

### 1.1 Repro del fallo (vitest 5.1.2 y 4.1.12)

```
TypeError [ERR_PACKAGE_IMPORT_NOT_DEFINED]: Package import specifier
"#module-evaluator" is not defined imported from
.../node_modules/.pnpm/vitest@5.1.2_.../node_modules/vitest/dist/chunks/index.6pLw0FLK.js
    at importNotDefined (node:internal/modules/esm/resolve:297:10)
    at packageImportsResolve (node:internal/modules/esm/resolve:747:9)
```

**Root cause (confirmado en R21):** vitest 4/5 usan subpath imports `#module-evaluator`. Con pnpm symlinks el `realpath` del chunk cruza el límite del paquete `.pnpm/...`, perdiendo el contexto del `imports` map. Node 24 lanza `ERR_PACKAGE_IMPORT_NOT_DEFINED`.

Fallo reproducido en 2026-12-02 con:
- `pnpm 9.12.0`
- `Node v24.15.0`
- `vite ^6.4.4` (override)
- pnpm workspaces (sin `node-linker=hoisted`)

### 1.2 Versión más nueva de 3.x

`pnpm view vitest versions` muestra que **3.2.7 es la última 3.x publicada**. No hay 3.3.x posterior. Ya estamos en la cima del release train 3.x.

---

## 2) Decisión final

### Pin exacto 3.2.7 en todos los workspaces

Cambios aplicados en `modern/`:

| Archivo | Antes | Después |
|---------|-------|---------|
| `modern/package.json` devDependencies.vitest | `"^3.2.6"` | `"3.2.7"` |
| `modern/apps/api/package.json` devDependencies.vitest | `"^3.2.6"` | `"3.2.7"` |
| `modern/apps/web/package.json` devDependencies.vitest | `"^3.2.6"` | `"3.2.7"` |
| `modern/packages/db/package.json` devDependencies.vitest | `"^3.2.6"` | `"3.2.7"` |
| `modern/packages/shared/package.json` devDependencies.vitest | `"^3.2.6"` | `"3.2.7"` |
| `modern/packages/db/migrations/f8-migrate/package.json` devDependencies.vitest | `"^3.2.6"` | `"3.2.7"` |
| `modern/package.json` pnpm.overrides | (sin `vitest`) | `"vitest": "3.2.7"`, `"@vitest/mocker": "3.2.7"` |

**Por qué pin exacto, no `~3.2.7`:** Al no haber más releases planeadas en 3.x (equipo vitest dejó de mantener 3.x: "Older majors (2.1.x, 3.x) are not maintained"), el caret/tilde no agrega valor. El pin exacto garantiza reproducibilidad total del CI contra lo que probamos localmente.

### Overrides `pnpm` para @vitest/mocker

Agregado `"@vitest/mocker": "3.2.7"` al override para prevenir que una dep transitiva saque un mocker 4.x via peer dep hoisting.

---

## 3) Trade-off aceptado

### Advisories conocidos (3 moderate, 0 high/critical)

Al quedarnos en 3.2.7 aceptamos conscientemente:

| CVE | Advisory | Severity | Patched in |
|-----|----------|----------|-----------|
| CVE-2026-84373 | GHSA-82fw-gwwq-j7x9 (Path Traversal `@vitest/mocker` redirect) | moderate (CVSS 5.9) | `>=4.1.11` |
| CVE-2026-112949 | GHSA-qxg6-89mg-rqv8 (Code injection `@vitest/mocker` manual mock) | moderate (CVSS 4.7) | `>=4.1.12` |

**Mitigaciones in-situ que reducen el riesgo real:**

1. **Dev-server-only.** Ambos son exploits del servidor `vitest`. En CI el dev server **no está expuesto**: `vitest run` es non-interactive, no abre socket público.
2. **localhost default.** El dev server bindea `127.0.0.1` por default. No reachable desde la red.
3. **Vite CORS hardening.** Vite 8 bloquea Origins cross-origin en el HMR socket. Vite 6.4.4 (nuestro pin por override) tiene parcialmente este hardening.
4. **No usamos `mockerPlugin`/`interceptorPlugin` custom.** Los advisories mencionan explícitamente que el vector es a través de "public `mockerPlugin()`/`interceptorPlugin()` API". Nuestros tests usan `vi.mock()` interno, no el plugin público.
5. **Non-admin users.** Si un dev corriera accidentalmente con la WebSocket expuesta, el impacto es "dev's browser same-origin", no prod.

**Justificación agregada:** Los 2 advisories son **moderate**, no critical/high. No hay vector de explotación remoto en nuestra configuración de CI ni dev local según las condiciones descritas.

---

## 4) Condición de re-evaluación

Reintentar upgrade a vitest 4.x o 5.x cuando **UNO** de estos se cumpla:

1. Upstream vitest cierre el issue del `#module-evaluator` con pnpm symlinks. Buscar milestone en:
   - https://github.com/vitest-dev/vitest/issues (filtro: `ERR_PACKAGE_IMPORT_NOT_DEFINED`)
   - Issue relacionado conocido: `vitest-dev/vitest#10698` (workspace module-runner duplicates). Probable fix en 5.2+.
2. Migramos el monorepo `modern/` a Node 22 LTS (engines ya permite `>=20.11.0`; bajar a `^22` resolvería el subpath import en algunos casos). Requiere coordinar bump en CI matrix.
3. Aparece advisory `high`/`critical` en vitest 3.2.7 (no hay hoy). En ese caso el trade-off cambia.

Este frente **no ejecuta** ninguna de las anteriores. R22 §13 restringe a "preparativos no destructivos".

---

## 5) Alternativas descartadas

| Alternativa | Razón |
|-------------|-------|
| `node-linker=hoisted` en `.npmrc` | Rompe aislamiento workspaces modern/, scope amplio. R21 ya lo descartó. |
| Downgrade a vitest 4.1.0-4.1.10 | Downgrade NO cierra los advisories (fix en 4.1.11+). |
| Rewrite tests para no usar `vi.mock` | 30+ archivos; esfuerzo prohibitivo. |
| Mover tests a Jest / Node test runner | Perdemos ESM-first, breaking migration mayor. |
| Bajar Node runtime a 22 LTS ahora | Cambio de runtime; R22 F5 NO-GO para cambios productivos. |

---

## 6) Verificación post-pin

```
pnpm --filter @shimano/api test
Test Files  67 passed (67)
      Tests  849 passed | 13 skipped (862)
   Duration  33.59s

pnpm --filter @shimano/db-f8-migrate test
Test Files  16 passed (16)
      Tests  92 passed (92)
   Duration  44.97s

pnpm typecheck
packages/shared typecheck: Done
packages/db typecheck: Done
apps/api typecheck: Done
apps/web typecheck: Done
packages/db/migrations/f8-migrate typecheck: Done

pnpm lint
0 errors, 22 warnings (todos pre-existentes, no-console/no-explicit-any)
```

Suite verde. Decisión inválida a partir del momento en que cualquiera de las condiciones de §4 se cumpla.
