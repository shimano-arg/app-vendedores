#!/usr/bin/env bash
# Uso: aplicar.sh <carpeta: nueva|respaldo> <vista>
# Valida la DDL con dry-run y, si pasa, la aplica. Volver atrás: aplicar.sh respaldo <vista>
set -euo pipefail
export CLOUDSDK_PYTHON="${CLOUDSDK_PYTHON:-$(cygpath -w "$(which python)")}"
dir="$(cd "$(dirname "$0")" && pwd)"
f="$dir/$1/$2.sql"
bq --project_id=app-vendedores-shimano query --use_legacy_sql=false --dry_run < "$f"
bq --project_id=app-vendedores-shimano query --use_legacy_sql=false < "$f"
