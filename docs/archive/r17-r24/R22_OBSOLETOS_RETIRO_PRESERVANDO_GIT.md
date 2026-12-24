# R22 Retiro de componentes obsoletos — preservando Git

**Fecha:** 2026-12-02
**Frente:** R22 Frente F §4
**Commit:** `83a919cc` — "R22 Frente F §4 — retiro backend-new/ + frontend-new/ preservando Git"
**Estado:** EJECUTADO. Histórico Git preservado 100%.

---

## 1) Alcance y método

Componentes retirados (identificados en R19-R21 como obsoletos sin consumidores vivos):

- `backend-new/` → `archive/backend-new-20261202/`
- `frontend-new/` → `archive/frontend-new-20261202/`

**Método:** `git mv` (rename) via `scripts/retire-obsolete-components.sh --execute`. Preserva el histórico completo, visible con `git log --follow archive/<name>-20261202/<file>`.

**NO se usó `rm -rf`.** Todas las carpetas siguen accesibles bajo `archive/`.

---

## 2) Verificación pre-ejecución (del script)

El script `scripts/retire-obsolete-components.sh` verifica automáticamente:

```
[retire] ---- analizando backend-new ----
[retire] backend-new: sin dependencias vivas detectadas
[retire] moved: backend-new -> archive/backend-new-20261202
[retire] ---- analizando frontend-new ----
[retire] frontend-new: sin dependencias vivas detectadas
[retire] moved: frontend-new -> archive/frontend-new-20261202
```

"Dependencia viva" = cualquiera de: workflow YAML referenciando el path, script/function con import/require real, entrada en root `package.json` scripts. El script **bloquea** si detecta alguna.

### Consumidores encontrados (todos docs/comentarios, no vivos)

- `scripts/retire-obsolete-components.sh` (el propio script que opera sobre el nombre).
- `scripts/perf/measure-vitals-app2.js` (comentario sobre `/app2/*`, no ejecuta).
- `functions/core/dual-write/transform-pedido-to-pg.js` (comentario JSDoc; actualizado a nuevo path).
- `src/pure/dual-write/transform-pedido-to-pg.js` (mirror; comentario actualizado).
- 15 archivos `.md` con referencias históricas (no requieren update, son históricos R17-R21).

---

## 3) Archivos generados por el retiro

### Movimientos registrados por git (`git status` muestra `renamed:`):

- `backend-new/` → `archive/backend-new-20261202/` (23 archivos movidos como renames)
- `frontend-new/` → `archive/frontend-new-20261202/` (todos los archivos salvo `package-lock.json`)

### Nuevos archivos

- `archive/backend-new-20261202/README.archive.md` — header explicando archivado + motivo R22.
- `archive/frontend-new-20261202/README.archive.md` — idem.
- `.gitattributes` (nuevo) con `export-ignore` para ambos paths archivados. Evita bloat en tarballs `git archive`.

### Archivo borrado

- `frontend-new/package-lock.json` (que quedaría en `archive/frontend-new-20261202/package-lock.json`) — borrado con `git rm` para cerrar las 20 alertas Dependabot apuntando a él.

**Nota:** `backend-new/` no tenía lockfile, solo `package.json`. Nada que borrar allí.

### Config actualizado

- `.github/dependabot.yml` — comentario documentando que los paths archivados NO reciben PRs automáticamente (porque no están listados como `directory:`).

---

## 4) Validación de preservación Git

### `git log --follow archive/backend-new-20261202/README.md`:

```
83a919cc R22 Frente F §4 — retiro backend-new/ + frontend-new/ preservando Git
5c364353 security: sanitize public documentation (#1492)
026e0705 feat(s10): backend TypeScript data layer + piloto solo-lectura (ADR-014) (#1477)
```

Historia completa anterior al retiro visible. El commit `5c364353` modificó el archivo cuando estaba en `backend-new/README.md`; `--follow` sigue el rename.

### Listado de renames en el commit:

```
rename backend-new/README.md -> archive/backend-new-20261202/README.md (100%)
rename backend-new/apps/api/index.ts -> archive/backend-new-20261202/apps/api/index.ts (100%)
...
rename frontend-new/vitest.config.ts -> archive/frontend-new-20261202/vitest.config.ts (100%)
delete mode 100644 frontend-new/package-lock.json
```

El `(100%)` indica similarity index 100% (idénticos post-rename). Git los detecta automáticamente como renames.

---

## 5) Impacto en Dependabot

Pre-retiro: **25 alertas abiertas** (R20_DEPENDABOT_DELTA.md §3) apuntando a paths viejos.

Post-retiro:

- **backend-new/ (6 alertas, incluye 1 critical):** paths ya no listados en `directory:` de dependabot.yml. Dependabot cierra al re-escanear el lunes.
- **frontend-new/ (20 alertas, incluye 3 critical):** lockfile borrado. Dependabot cierra inmediatamente al re-escanear.

**Total esperado post-rescan:** 25 alertas cerradas / 0 alertas abiertas en código activo con fix disponible.

Las 3 alertas moderate en `modern/` (vitest 3.2.7) quedan abiertas pero están **justificadas** (ver `R22_VITEST_VERSION_DECISION.md`).

---

## 6) Rollback (si alguna vez hace falta)

**Reversión completa:**

```bash
# 1. Revertir el commit
git revert 83a919cc

# O equivalentemente, rollback manual:
git mv archive/backend-new-20261202 backend-new
git mv archive/frontend-new-20261202 frontend-new
git restore --source=HEAD~1 .gitattributes .github/dependabot.yml \
  functions/core/dual-write/transform-pedido-to-pg.js \
  src/pure/dual-write/transform-pedido-to-pg.js

# 2. Si se borró package-lock.json, regenerar:
cd frontend-new/
npm install  # regenera lockfile

# 3. Si se habia agregado dependabot.yml ignore, revertirlo también
```

**Reversión parcial (solo uno de los dos):**

```bash
git mv archive/backend-new-20261202 backend-new
# O
git mv archive/frontend-new-20261202 frontend-new
npm install --package-lock-only  # si frontend-new, regenera lockfile
```

`git log --follow` sigue trazando la historia pre-move, incluso tras múltiples movimientos.

---

## 7) Preservación de App Reclamos

Verificado: `apps/app-reclamos/` NO está en `COMPONENTS=("backend-new" "frontend-new")` del script. El retiro **no toca** app-reclamos. CI `.github/workflows/reclamos-ci.yml` sigue activo.

```bash
grep -r "app-reclamos" scripts/retire-obsolete-components.sh
# → no matches  (confirmado 2026-12-02)
```

---

## 8) Referencias

- Commit del retiro: `83a919cc`
- Commit del STAMP bump: `1ec2a39b` (menor, para alinear a 20261202)
- Commit del vitest pin: `15bc07e9` (frente separado, mismo PR)
- Doc dry-run previa: `R21_BACKEND_FRONTEND_NEW_RETIRE_DIFF.md`
- Base de alertas Dependabot: `R20_DEPENDABOT_DELTA.md`
- Script usado: `scripts/retire-obsolete-components.sh` (R20 §7)
