#!/usr/bin/env bash
# Uso: bash correr_gate.sh <archivo.sql> <salida.csv> [vista]
# Corre una consulta de control sin caché y guarda la salida en CSV.
set -euo pipefail
if [ -z "${CLOUDSDK_PYTHON:-}" ]; then py="$(cygpath -w "$(which python)")"; export CLOUDSDK_PYTHON="$py"; fi
params=()
if [ -n "${3:-}" ]; then params=(--parameter="vista:STRING:$3"); fi
bq --project_id=app-vendedores-shimano query --use_legacy_sql=false --nouse_cache \
  --format=csv --max_rows=100000 ${params[@]+"${params[@]}"} < "$1" > "$2"
