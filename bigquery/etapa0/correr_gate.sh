#!/usr/bin/env bash
# Uso: correr_gate.sh <archivo.sql> <salida.csv> [vista]
# Corre una consulta de control sin caché y guarda la salida en CSV.
set -euo pipefail
export CLOUDSDK_PYTHON="${CLOUDSDK_PYTHON:-$(cygpath -w "$(which python)")}"
params=()
if [ "${3:-}" != "" ]; then params=(--parameter="vista:STRING:$3"); fi
bq --project_id=app-vendedores-shimano query --use_legacy_sql=false --nouse_cache \
  --format=csv --max_rows=100000 "${params[@]}" < "$1" > "$2"
