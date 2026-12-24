#!/usr/bin/env bash
# Uso: dryrun_dependientes.sh vista1 vista2 ...  -> dry-run de SELECT * de cada una.
export CLOUDSDK_PYTHON="${CLOUDSDK_PYTHON:-$(cygpath -w "$(which python)")}"
fallas=0
for v in "$@"; do
  out=$(bq --project_id=app-vendedores-shimano query --use_legacy_sql=false --dry_run "SELECT * FROM shimano_app.$v" 2>&1 | grep -v -i warn | tr '\n' ' ')
  if echo "$out" | grep -q "successfully validated"; then echo "OK    $v"; else echo "FALLA $v: $out"; fallas=$((fallas+1)); fi
done
exit $fallas
