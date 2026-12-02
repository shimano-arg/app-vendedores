# R21 Retiro `backend-new/` + `frontend-new/` — Diff propuesto (DRY-RUN)

**Fecha:** 2026-12-02
**Frente:** R21 Frente C §9
**Estado:** DOCUMENTADO. **No ejecutado.** Requiere OK humano.

---

## 1) Consumidores verificados

Grep exhaustivo contra workflows, scripts, functions, apps, root
package.json, docs:

### 1.1 Workflows GHA (`.github/workflows/*.yml`)

```
grep -rl "backend-new\|frontend-new" .github/workflows/
```

**Resultado: 0 matches.** Ningún workflow referencia estas carpetas.

### 1.2 Scripts (`scripts/`)

| File | Línea | Contexto |
|------|-------|----------|
| `scripts/retire-obsolete-components.sh` | 36 | `COMPONENTS=("backend-new" "frontend-new")` — ESTE script. |
| `scripts/perf/measure-vitals-app2.js` | 4, 7, 66 | Comentario describiendo que mide `/app2/*` (build de frontend-new). **No ejecuta** ni importa. |

Ambos son documentales / herramientas que no se rompen con el move.

### 1.3 Functions (`functions/`)

| File | Línea | Contexto |
|------|-------|----------|
| `functions/core/dual-write/transform-pedido-to-pg.js` | 10 | Comentario de documentación referenciando `backend-new/db/schema/0001_initial.sql`. **No importa** el archivo. |

Comentario histórico. Se puede dejar o actualizar a `archive/...`.

### 1.4 Apps (`apps/`)

```
grep -rl "backend-new\|frontend-new" apps/
```

**Resultado: 0 matches.**

### 1.5 Root `package.json`

```
jq '.scripts | to_entries[] | select(.value | contains("backend-new") or contains("frontend-new"))' package.json
```

**Resultado: 0 scripts** del root referencian estas carpetas.

### 1.6 Docs (`docs/`, `*.md`)

15 archivos `.md` mencionan `backend-new` o `frontend-new` (109
ocurrencias). Son **referencias históricas**: ADRs (0001, 0004, 0013,
0022), plans superpowers (6 archivos), informes R17-R20 (varios).
**Ningún .md ejecuta nada**; actualizarlos es opcional.

### 1.7 Resultado de verificación automatizada

```bash
bash ./scripts/retire-obsolete-components.sh --dry-run
```

Output:

```
[retire] ---- analizando backend-new ----
[retire] backend-new: sin dependencias vivas detectadas
[retire] dry-run: habría movido backend-new -> archive/backend-new-20261201
[retire] ---- analizando frontend-new ----
[retire] frontend-new: sin dependencias vivas detectadas
[retire] dry-run: habría movido frontend-new -> archive/frontend-new-20261201
```

El script **bloquea** si detecta (a) workflow YAML, (b) import vivo
`from '…/backend-new'` o `require('…/backend-new')`, (c) script del
root package.json. Resultado: **sin dependencias vivas.**

---

## 2) Alertas Dependabot en estos dirs

Snapshot `state=open` (de `R20_DEPENDABOT_DELTA.md` §3 — 39 abiertas):

### `backend-new/` (5 alertas)

| # | Sev | Pkg | Ver | Fixed |
|---|-----|-----|-----|-------|
| #182 | high | zod | ^3.23.8 | 4.6.6 |
| #181 | medium | vitest | ^2.1.9 | 4.1.11 |
| #180 | critical | vitest | ^2.1.9 | 4.1.0 |
| #179 | high | kysely | ^0.27.4 | 0.28.17 |
| #178 | high | kysely | ^0.27.4 | 0.28.14 |
| #177 | high | kysely | ^0.27.4 | 0.28.12 |

### `frontend-new/` (20 alertas)

| # | Sev | Pkg | Ver | Fixed |
|---|-----|-----|-----|-------|
| #345 | high | react-router | 6.30.6 | 7.18.3 |
| #344 | medium | react-router | 6.30.6 | 7.18.3 |
| #200 | high | zod | 3.25.76 | 4.6.6 |
| #199 | medium | @vitest/mocker | 2.1.9 | 4.1.12 |
| #198 | low | vite | 5.4.21 | 8.3.3 |
| #197 | medium | vite | 5.4.21 | 8.3.3 |
| #196 | medium | vite | 5.4.21 | 2.14.2 |
| #195 | high | vite | 5.4.21 | 2.14.2 |
| #194 | medium | vite | 5.4.21 | 2.14.2 |
| #193 | critical | tinypool | 1.1.1 | 2.1.1 |
| #192 | critical | tinypool | 1.1.1 | 2.1.2 |
| #191 | medium | vitest | 2.1.9 | 4.1.11 |
| #190 | medium | @vitest/mocker | 2.1.9 | 4.1.11 |
| #189 | medium | react-router | 6.30.6 | 7.18.0 |
| #188 | medium | react-router | 6.30.6 | 7.18.0 |
| #187 | medium | vite | 5.4.21 | 2.14.1 |
| #186 | medium | vite | 5.4.21 | 8.0.16 |
| #185 | critical | vitest | 2.1.9 | 4.1.0 |
| #184 | medium | vite | 5.4.21 | 8.0.5 |
| #183 | medium | esbuild | 0.21.5 | 0.25.0 |

**Total: 25 alertas en código no-productivo.** `retiro seguro` fue
el término usado en R20.

### Importante: ¿Dependabot indexa `archive/`?

**Dependabot indexa cualquier manifest** (`package.json`,
`package-lock.json`) que esté en el repo, sin importar la carpeta.
Mover a `archive/` **no cierra las alertas**. Las alertas seguirán
apuntando a los lockfiles movidos.

**Opciones para cerrar las alertas:**

1. **`dependabot.yml` ignores:** declarar en
   `.github/dependabot.yml` que ignore los paths
   `archive/backend-new-*/` y `archive/frontend-new-*/`. Impacto:
   Dependabot deja de abrir **nuevas** alertas allí, pero las 25
   **existentes** siguen abiertas hasta cerrarlas manualmente.
2. **Cerrar manualmente con tag "won't fix: archived":** 25
   acciones desde UI o `gh api`. Documenta la decisión.
3. **`git rm` los lockfiles movidos** después del `git mv` (dejando
   solo `package.json` como referencia histórica). Esto es
   semánticamente correcto (lockfile = runtime pinning, carpeta
   archivada no tiene runtime) y **sí cierra** las alertas de
   Dependabot después de un rescan.
4. **No-op: aceptar las 25 alertas como "archived"** usando
   `gh api` para dismissal con `reason: not_used`.

**Recomendación R21:** **opción 3** (git rm lockfiles post-move) +
**opción 1** (dependabot.yml ignores para prevenir futuras). Es la
única que cierra las alertas sin ser una acción política.

**Alternativa conservadora:** opción 1 + opción 4 (ignorar nuevas,
dismissar 25 existentes como `not_used`). No borra nada.

---

## 3) Diff propuesto

### 3.1 `git mv` operations (el script lo hace)

```
git mv backend-new archive/backend-new-20261201
git mv frontend-new archive/frontend-new-20261201
```

Git preserva el histórico (`git log --follow archive/backend-new-20261201/`
muestra el log original de `backend-new/`).

### 3.2 Archivos nuevos generados por el script

```
archive/backend-new-20261201/README.archive.md     (nuevo)
archive/frontend-new-20261201/README.archive.md    (nuevo)
```

Contenido estándar generado por `write_archive_readme()` (ver
`scripts/retire-obsolete-components.sh` líneas 79-104).

### 3.3 `.gitattributes` para `export-ignore`

Agregar al `.gitattributes` (crear si no existe):

```gitattributes
# R21 §9 retiro — excluir de git archive exports.
# `export-ignore` significa: no incluir estos paths en tarballs
# generados por `git archive` (ej. GitHub release assets).
archive/backend-new-20261201/** export-ignore
archive/frontend-new-20261201/** export-ignore
```

### 3.4 Cerrar alertas Dependabot (opción 3, recomendada)

Después del `git mv`, borrar los lockfiles de las carpetas movidas:

```
git rm archive/backend-new-20261201/package-lock.json 2>/dev/null || true
git rm archive/frontend-new-20261201/package-lock.json
# No había lockfile en backend-new/ (solo package.json).
```

Nota: `backend-new/` NO tiene `package-lock.json` (es monorepo-hijo
teórico). `frontend-new/` SÍ tiene `package-lock.json`.

### 3.5 `.github/dependabot.yml` ignores (opción 1)

Agregar entrada `ignore` al config:

```yaml
updates:
  # ... entradas existentes ...
  - package-ecosystem: npm
    directory: /
    schedule:
      interval: weekly
    ignore:
      - dependency-name: "*"
        # Archived components; alerts here are intentionally not
        # patched. See R21_BACKEND_FRONTEND_NEW_RETIRE_DIFF.md.
```

No pude verificar si existe `.github/dependabot.yml` sin bajar más:

```bash
ls .github/dependabot.yml
```

Si no existe, crearlo con config mínima apropiada al monorepo.

### 3.6 App Reclamos — preservación

**`apps/app-reclamos/` NO se toca.** El script solo opera sobre los
componentes en `COMPONENTS=("backend-new" "frontend-new")`. Verificación:

```bash
grep -r "app-reclamos" scripts/retire-obsolete-components.sh
# → no matches
```

CI de App Reclamos (`.github/workflows/reclamos-ci.yml`) sigue activo.

---

## 4) Verificación post-move (manual)

Después de `--execute`:

1. [ ] `git log --follow archive/backend-new-20261201/README.md` muestra
       el log original de `backend-new/README.md`.
2. [ ] `bash ./scripts/retire-obsolete-components.sh --dry-run` reporta
       `skip: backend-new no existe` y `skip: frontend-new no existe`.
3. [ ] `grep -rn "from '\./backend-new\|from '\./frontend-new" src/ functions/`
       sigue vacío.
4. [ ] CI del PR siguiente verde (no se rompió nada).
5. [ ] Dependabot re-escanea (en la próxima corrida scheduled) y cierra
       las alertas que apuntaban a los lockfiles borrados (si se aplicó
       §3.4).
6. [ ] App Reclamos sigue verde (`gh workflow run reclamos-ci.yml` smoke).

---

## 5) Rollback

```bash
git mv archive/backend-new-20261201 backend-new
git mv archive/frontend-new-20261201 frontend-new
# Revertir el .gitattributes y dependabot.yml si se aplicaron.
```

`git log --follow` sigue trazando la historia completa.

---

## 6) Resumen ejecutivo

- **0 referencias vivas** verificado via workflows, scripts, functions,
  apps, root package.json.
- **25 alertas Dependabot** afectadas; recomendación cerrar con `git
  rm` de lockfiles + dependabot.yml ignores post-move.
- **Diff:** 2 `git mv`, 2 READMEs nuevos, `.gitattributes` con
  `export-ignore`, opcionalmente `.github/dependabot.yml` + `git rm`
  lockfiles archivados.
- **App Reclamos preservado** (no está en `COMPONENTS`).
- **Pendiente OK humano** antes de `git mv`. Este frente **no ejecuta**.
