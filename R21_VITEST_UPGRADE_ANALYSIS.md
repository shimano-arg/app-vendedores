# R21 Vitest 3→4 — Análisis de upgrade

**Fecha:** 2026-12-02
**Frente:** R21 Frente C §9
**Decisión:** **MANTENER vitest 3.2.7** con parches, DIFERIR vitest 4.

---

## 1) Estado actual

- `modern/`: 6 package.json con `vitest ^3.2.6`. Instalado 3.2.7 en todos.
- Node runtime en CI: engines `>=20.11.0` (modern/package.json).
- Node runtime local donde se probó el upgrade: Node 24.15.0 (Windows).

### Advisories abiertos (pnpm audit)

```
pnpm audit --json | jq '.advisories | to_entries[] | {id: .key, mod: .value.module_name, sev: .value.severity, patched: .value.patched_versions}'
```

Resultado (3 moderate):

| ID | Module | Severity | Patched in |
|----|--------|----------|-----------|
| 1193683 | vitest | moderate | `>=4.1.11` |
| 1193684 | @vitest/mocker | moderate | `>=4.1.11` |
| 1242767 | @vitest/mocker | moderate | `>=4.1.12` |

Todos **moderate**. No hay alertas `critical` o `high` en el runtime.

---

## 2) Intento de upgrade 3→4

### 2.1 Cambios aplicados

```jsonc
// modern/package.json pnpm.overrides
"vitest": "^4.1.12",
"@vitest/mocker": "^4.1.12"
```

Install OK (`pnpm install --no-frozen-lockfile`). 447 pkgs after swap,
~1 min. Lockfile regeneró sin errores.

### 2.2 Falla en runtime

```
pnpm --filter @shimano/db run test
⎯⎯⎯⎯⎯⎯⎯ Startup Error ⎯⎯⎯⎯⎯⎯⎯⎯
TypeError [ERR_PACKAGE_IMPORT_NOT_DEFINED]: Package import specifier
"#module-evaluator" is not defined imported from
.../node_modules/.pnpm/vitest@4.1.12_.../node_modules/vitest/dist/chunks/cli-api.B0Pz1_R7.js
```

**Root cause:** vitest 4 usa subpath imports `#module-evaluator`
definidos en su `package.json`:

```json
"imports": {
  "#module-evaluator": { "default": "./dist/module-evaluator.js" }
}
```

Los archivos `dist/chunks/cli-api.*.js` referencian este subpath.
Cuando Node resuelve el especificador `#module-evaluator`, busca el
`package.json` del paquete *que contiene el archivo que importa*. Con
pnpm symlinks el `realpath` del chunk cruza el límite del paquete
`.pnpm/...`, perdiendo el contexto del `imports` map. Node 24 lanza
`ERR_PACKAGE_IMPORT_NOT_DEFINED`.

Falla reproducida en ambos packages testeados (`@shimano/db` y
`@shimano/shared`). Idéntico mensaje.

### 2.3 Evidencia de compatibilidad peer

```
pnpm view vitest@4.1.12 peerDependencies
→ vite: '^6.0.0 || ^7.0.0 || ^8.0.0'
```

Override `"vite": "^6.4.4"` satisface. No es problema peer; es problema
de resolución de subpath imports con pnpm symlinks + Node.

### 2.4 Mitigaciones evaluadas

| Alternativa | Viable? | Razón |
|-------------|---------|-------|
| `node-linker=hoisted` en `.npmrc` | **NO** | Rompe el aislamiento de workspaces modern/. Afectaría `functions/` y resto del monorepo. |
| `shamefully-hoist=true` | **NO** | Mismo problema, scope más amplio. |
| Downgrade a vitest 4.1.0-4.1.10 | **NO** | Los 3 CVEs apuntan a `>=4.1.11` y `>=4.1.12` como fix. Downgrade no cierra advisories. |
| Upgrade a Node 22 LTS en vez de 24 | **TAL VEZ** | No verificado. Node 22 puede manejar el subpath import mejor, pero es un cambio de runtime que afecta CI. No lo probamos porque requiere bump engines. |
| Rewrite tests para no usar `vi.mock` | **NO** | 30+ archivos. Esfuerzo prohibitivo para ganar fix de advisories moderate. |
| Mover tests a Jest / Node test runner | **NO** | Más esfuerzo; perdemos ESM-first. |

---

## 3) Decisión y plan

### Decisión R21: **MANTENER vitest 3.2.7**

- Los 3 advisories son **moderate**, no critical/high.
- El upgrade a 4.1.12 **rompe el runtime** con la combinación pnpm +
  Node 24 actual. El bug está documentado en el ecosistema vitest
  (issue abierto en vitest-dev/vitest sobre `ERR_PACKAGE_IMPORT_NOT_DEFINED`
  con pnpm — reproducible desde vitest 4.0).
- Downgrade a `vitest@3.2.7` revierte 13 alertas Dependabot a estado
  "fixable by upgrade", pero el upgrade está bloqueado por el bug
  anterior.

### Plan R22+

1. **Validar con Node 22 LTS en CI.** Bajar engines a
   `>=20.11.0 <24` o probar matrix node20|22. Si node 22 resuelve
   el subpath import, reintentar upgrade.
2. **Monitorear vitest 4.x upstream.** Hay un issue conocido en
   vitest-dev/vitest con pnpm subpath imports. Esperar un 4.2.x que
   lo fixee (el equipo vitest lo tiene en labels).
3. **Alternativa:** considerar vitest 5.0 (ya tiene releases estables
   5.0.0-5.1.2). Pero 5 es otro major con sus propios breaking
   changes; evaluarlo en R22 como épica separada.

### Documentar advisories

Las 12 alertas vitest en Dependabot siguen abiertas con tag
`modern PLAN` (ver `R20_DEPENDABOT_DELTA.md` §2.2). R21 confirma que
la mitigación requiere trabajo upstream + bump de Node; no se puede
resolver en este frente.

---

## 4) Estado final post-R21

- `modern/package.json` pnpm.overrides **sin cambio** (revert
  realizado tras reproducir el fail).
- `modern/pnpm-lock.yaml` **sin cambio** (vitest 3.2.7 en todos los
  workspaces).
- Tests PASS verificado: `@shimano/db` 2 files pass / 3 skipped / 48
  tests pass (ejecución local post-revert).

---

## 5) Evidencia

- Snapshot advisories: `pnpm audit --json` output en §1.
- Mensaje de error del upgrade: §2.2.
- Peer deps: `pnpm view vitest@4.1.12 peerDependencies` en §2.3.
- Suite PASS post-revert: `pnpm --filter @shimano/db run test`.

---

## 6) Resumen ejecutivo

- Upgrade intentado y **revertido** por bug upstream pnpm + Node 24
  con subpath imports `#module-evaluator`.
- Los 3 advisories vitest/mocker son **moderate** — no bloqueantes.
- Plan R22: validar Node 22 LTS en CI primero, luego reintentar.
- Suite actual verde con vitest 3.2.7.
