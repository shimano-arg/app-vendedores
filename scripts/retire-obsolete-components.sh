#!/usr/bin/env bash
# R20 Frente F §7 — Retiro seguro de componentes obsoletos.
#
# Mueve `backend-new/` y `frontend-new/` a `archive/<name>-20261201/` via
# `git mv`, preservando el histórico Git completo. No borra. Documenta el
# motivo en el README del archivo.
#
# USO:
#   ./scripts/retire-obsolete-components.sh --dry-run    # default
#   ./scripts/retire-obsolete-components.sh --execute    # requiere git clean worktree
#
# REGLAS DURAS:
#   - NO ejecuta destino de retiro si se detectan referencias vivas.
#   - "Referencias vivas" = workflow YAML, package.json scripts, CI runner,
#     o import real (ES6 import / require) desde código que corre en algún
#     test suite. Comentarios y docs NO cuentan como referencia viva.
#   - NO borra archivos. Solo mueve.
#   - NO toca Git history de main; opera sobre la rama actual.
#
# SALIDAS:
#   - stdout: progress por componente.
#   - exit 0: dry-run OK o execute OK.
#   - exit 1: bloqueo (dep viva detectada).
#   - exit 2: git worktree dirty con --execute.

set -euo pipefail

SCRIPT_DIR="$( cd -- "$( dirname -- "${BASH_SOURCE[0]:-$0}" )" &> /dev/null && pwd )"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

MODE="${1:---dry-run}"
ARCHIVE_DIR="archive"
STAMP="20261201"

COMPONENTS=("backend-new" "frontend-new")

# ---- helpers -------------------------------------------------

log() { echo "[retire] $*"; }

check_live_deps() {
  local comp="$1"
  local escaped
  escaped="$(printf '%s' "$comp" | sed 's/[.[\*^$/]/\\&/g')"

  # Fuentes consideradas "vivas"
  local live_rc=0

  # 1) Workflows GHA (.github/workflows/*.yml)
  if git ls-files .github/workflows 2>/dev/null | xargs -r grep -l "$escaped/" 2>/dev/null; then
    log "BLOQUEO: $comp referenciado en un workflow GHA ^"
    live_rc=1
  fi

  # 2) scripts/ y functions/ (código que corre fuera del scope de modern/)
  if git ls-files scripts functions 2>/dev/null | \
      grep -v -E '(README|\.md)$' | \
      xargs -r grep -l "\bfrom '\./$escaped/\|from '\.\./$escaped/\|require('\./$escaped/\|require('\.\./$escaped/" 2>/dev/null; then
    log "BLOQUEO: $comp con import/require vivo ^"
    live_rc=1
  fi

  # 3) package.json scripts del root
  if grep -E "\"[^\"]*\":\\s*\"[^\"]*$escaped/" package.json 2>/dev/null | grep -v '^\s*$'; then
    log "BLOQUEO: $comp en script del package.json raíz"
    live_rc=1
  fi

  return $live_rc
}

ensure_archive_dir() {
  if [[ ! -d "$ARCHIVE_DIR" ]]; then
    mkdir -p "$ARCHIVE_DIR"
  fi
}

write_archive_readme() {
  local comp="$1"
  local dest="$ARCHIVE_DIR/${comp}-${STAMP}"
  cat > "$dest/README.archive.md" <<EOF
# $comp — archivado $STAMP

Este directorio es un componente deprecado del repo. Se movió a \`archive/\`
para preservar histórico sin dejarlo accesible como código activo.

## Motivo (R20 Frente F)

- Sin CI activo (ver \`.github/workflows/\`).
- Sin consumidores vivos tras verificación \`scripts/retire-obsolete-components.sh\`.
- Acumuló alertas Dependabot que no justifican mantenerlo vivo.

## Re-habilitación (si alguna vez hace falta)

1. \`git mv archive/${comp}-${STAMP} ${comp}\`
2. Revisar lockfiles vs el patch Dependabot vigente al momento del retiro.
3. Volver a conectar a un workflow explícito.

## Alcance

Mover **no** borra. Toda la historia Git (\`git log --follow\`) se preserva.
EOF
}

# ---- main ---------------------------------------------------

log "modo: $MODE"
log "cwd: $PWD"

if [[ "$MODE" == "--execute" ]]; then
  if [[ -n "$(git status --porcelain)" ]]; then
    log "FATAL: git worktree sucio. Hacer commit/stash antes."
    exit 2
  fi
fi

exit_code=0

for comp in "${COMPONENTS[@]}"; do
  log "---- analizando $comp ----"
  if [[ ! -d "$comp" ]]; then
    log "skip: $comp no existe"
    continue
  fi

  if ! check_live_deps "$comp"; then
    log "$comp tiene dependencia viva — NO retirar"
    exit_code=1
    continue
  fi

  log "$comp: sin dependencias vivas detectadas"

  if [[ "$MODE" == "--execute" ]]; then
    ensure_archive_dir
    local_dest="$ARCHIVE_DIR/${comp}-${STAMP}"
    if [[ -e "$local_dest" ]]; then
      log "FATAL: $local_dest ya existe — abort"
      exit 1
    fi
    git mv "$comp" "$local_dest"
    write_archive_readme "$comp"
    git add "$local_dest/README.archive.md"
    log "moved: $comp -> $local_dest"
  else
    log "dry-run: habría movido $comp -> $ARCHIVE_DIR/${comp}-${STAMP}"
  fi
done

if [[ "$MODE" != "--execute" ]]; then
  log ""
  log "Dry-run terminado. Para ejecutar: $0 --execute"
  log "Requiere git worktree limpio."
fi

exit $exit_code
