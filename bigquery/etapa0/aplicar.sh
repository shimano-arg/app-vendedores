#!/usr/bin/env bash
# Uso: bash aplicar.sh <nueva|respaldo|respaldo_errorN> <vista>
# Valida la DDL con dry-run y, si pasa, la aplica.
# Volver atrás: bash aplicar.sh respaldo <vista> (o respaldo_errorN, el respaldo de antes del error N;
#   por ejemplo: bash aplicar.sh respaldo_error7 v_backorder_reconstruido_mensual)
set -euo pipefail
[[ "${1:-}" =~ ^(nueva|respaldo|respaldo_error[0-9]+)$ ]] || { echo "carpeta invalida: '${1:-}' (nueva|respaldo|respaldo_errorN)" >&2; exit 2; }
[[ "${2:-}" =~ ^[a-z0-9_]+$ ]] || { echo "vista invalida: '${2:-}'" >&2; exit 2; }
if [ -z "${CLOUDSDK_PYTHON:-}" ]; then py="$(cygpath -w "$(which python)")"; export CLOUDSDK_PYTHON="$py"; fi
dir="$(cd "$(dirname "$0")" && pwd)"
f="$dir/$1/$2.sql"
[ -f "$f" ] || { echo "no existe $f" >&2; exit 2; }
# La DDL tiene que crear exactamente la vista pedida (evita pisar otra por error).
grep -qE "^CREATE OR REPLACE VIEW \`[^\`]*\.shimano_app\.$2\`" "$f" || { echo "$f no crea la vista $2" >&2; exit 2; }
bq --project_id=app-vendedores-shimano query --use_legacy_sql=false --dry_run < "$f"
bq --project_id=app-vendedores-shimano query --use_legacy_sql=false < "$f"
