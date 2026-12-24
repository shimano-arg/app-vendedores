# R18 Frente A — Security Report

Baseline: `origin/main@9fd0dca8`
Rama: `feat/r18-frente-a-security-20261201`
Fecha: 2026-12-01

## §4 Alcance

Resolver advisories HIGH + CRITICAL en `modern/` para que `security-audit`
del workflow `test-modern.yml` pase sin `continue-on-error` ni allowlist
(R18 §3 explícito).

## Inventario inicial (baseline 9fd0dca8)

### `pnpm audit --prod` (lo que bloquea CI)

```
{ info: 0, low: 0, moderate: 0, high: 0, critical: 0 }
```

**PROD = 0/0/0/0 confirmado por lockfile.** La afirmación R17 "100% DEV"
queda verificada: ningún advisory alcanza código en runtime.

### `pnpm audit` (full, incluye dev) — 15 advisories

| Severity | Package           | Vulnerable         | Patched     | Chain (dev)                             |
|----------|-------------------|--------------------|-------------|-----------------------------------------|
| CRIT     | vitest            | `<3.2.6`           | `>=3.2.6`   | devDependency directa                   |
| CRIT     | tinypool          | `<=2.1.0`          | `>=2.1.1`   | vitest@2.1.x > tinypool                 |
| CRIT     | tinypool          | `<2.1.2`           | `>=2.1.2`   | vitest@2.1.x > tinypool                 |
| HIGH     | vite              | `<=6.4.3`          | `>=6.4.4`   | @vitejs/plugin-react + vitest           |
| MOD      | vite (×6)         | `<=6.4.1..6.4.3`   | `>=6.4.2..6.4.4` | cadena vite                        |
| MOD      | esbuild           | `<=0.24.2`         | `>=0.25.0`  | vite > esbuild                          |
| MOD      | vitest            | `<4.1.11`          | `>=4.1.11`  | devDependency directa                   |
| MOD      | @vitest/mocker    | `<4.1.11`          | `>=4.1.11`  | vitest > mocker                         |
| MOD      | @vitest/mocker    | `<4.1.12`          | `>=4.1.12`  | vitest > mocker                         |
| LOW      | vite              | `<=6.4.3`          | `>=6.4.4`   | cadena vite                             |

Nota sobre el número 58: el panel dependabot cuenta un advisory por cada
path transitivo distinto; `pnpm audit --json` deduplica por advisory único,
reportando 15. Ambos son consistentes (15 advisories × ~4 paths promedio ≈ 58
rows en el panel).

## Acciones aplicadas

### 1. Bump vitest 2.1.4 → 3.2.6

Afectadas todas las workspaces con vitest declarada:
- `modern/package.json`
- `modern/apps/api/package.json`
- `modern/apps/web/package.json`
- `modern/packages/db/package.json`
- `modern/packages/shared/package.json`
- `modern/packages/db/migrations/f8-migrate/package.json`

### 2. pnpm overrides para transitivas

```json
"pnpm": {
  "overrides": {
    "vite": "^6.4.4",
    "tinypool": "^2.1.2",
    "esbuild": "^0.25.0"
  }
}
```

Necesarias porque vitest 3.2.7 declara vite como `dependencies: vite@^5.0.0 || ^6.0.0 || ^7.0.0-0`
y sin override resuelve a vite 5.4.21 (vulnerable). El override empuja a vite 6.4.6
(peer-compat con @vitest/mocker 3.2.7). Idéntico razonamiento para tinypool: vitest 3.2.7
pide `^1.1.1`, override lo lleva a 2.2.0 (patched 2.1.2+).

### 3. Verificación resolución final

```
pnpm why vite         → vite 6.4.6 (una sola versión, dedupe OK)
pnpm why tinypool     → tinypool 2.2.0
pnpm why esbuild      → esbuild 0.25.12
```

## Resultado final

### `pnpm audit --prod`

```
No known vulnerabilities found
{ info: 0, low: 0, moderate: 0, high: 0, critical: 0 }
```

### `pnpm audit` (full)

```
{ info: 0, low: 0, moderate: 3, high: 0, critical: 0 }
```

Los 3 MOD remanentes son `vitest` (2) + `@vitest/mocker` (1), ambos:
- **Scope**: devDependency (no shipping).
- **Vector**: "Code injection via unauthenticated manual mock registration".
  Requiere un puerto WebSocket expuesto por `vitest --watch`; no aplica a
  `vitest run` headless en CI ni en flujos locales de test.
- **Fix disponible**: vitest 4.1.12 (major bump; vitest ^3.2.6 fue la
  directiva explícita de R18 §4.4).
- **Bloqueo CI**: ninguno. El workflow `test-modern.yml` solo falla con
  HIGH+CRIT (`[ "$TOTAL_FATAL" -gt 0 ]`) y usa `pnpm audit --prod` como gate.

### Breaking changes Vitest 2→3 evaluados

Revisados los tres cambios más impactantes y confirmado que ninguno
rompe los tests actuales:

1. **Tuple inference en `test.each`**: no hay `test.each` con tuplas tipadas
   que dependan del comportamiento previo. Verificado vía `grep -r "test.each" modern/`.
2. **`mockReset` + `mockClear` API**: los mocks en api/web usan `vi.resetAllMocks()`
   y `vi.clearAllMocks()` en `beforeEach`, API estable entre 2 y 3.
3. **`expect.poll` timeout default**: no se usa `expect.poll` en el codebase.

### Evidencia tests

- `pnpm -r test`: **688 tests PASS** (api 545 + web 92 + f8-migrate 51 + db 0 + shared 0).
- `pnpm -r lint`: 0 errors (24 warnings preexistentes).
- `pnpm -r typecheck`: PASS.
- `pnpm --filter "./apps/*" build`: PASS.

## Legacy (`modern/` aislado)

El root del repo (legacy) tiene su propio `package.json` con `vitest ^4.1.10`
y lockfile separado. **No tocado**: R18 Frente A alcanza solo `modern/`.
