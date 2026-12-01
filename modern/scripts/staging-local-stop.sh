#!/usr/bin/env bash
# staging-local-stop.sh - R19 Frente A
#
# Apagado limpio del staging arrancado por staging-local-start.sh.
# SIGTERM a cada PID + settle 2s + pg:stop fast.

set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODERN_DIR="$(dirname "${SCRIPT_DIR}")"
PID_FILE="${SCRIPT_DIR}/.staging-local.pids"
LOG_DIR="${SCRIPT_DIR}/logs"

step() { printf '\033[36m[staging-local-stop] %s\033[0m\n' "$*"; }

if [ ! -f "${PID_FILE}" ]; then
  step 'No .staging-local.pids encontrado - nada que apagar.'
  exit 0
fi

# Orden reverso del arranque: web, api, auth-emulator, postgres.
ORDER=(web api auth-emulator postgres)

declare -A PIDS
while IFS='=' read -r name procId; do
  if [ -n "${name:-}" ] && [ -n "${procId:-}" ]; then
    PIDS["${name}"]="${procId}"
  fi
done < "${PID_FILE}"

for name in "${ORDER[@]}"; do
  pid="${PIDS[${name}]:-}"
  [ -z "${pid}" ] && continue
  step "Apagando ${name} (PID ${pid})..."
  if kill -0 "${pid}" 2>/dev/null; then
    kill -TERM "${pid}" 2>/dev/null || true
    # dar 500ms antes de pasar al siguiente
    sleep 0.5
  else
    echo "  ${name} ya no corria"
  fi
done

step 'Settle 2s...'
sleep 2

# PG stop explicito via pg_ctl fast (por si tsx murio pero postgres.exe quedo).
step 'Postgres stop (pg_ctl fast)...'
(cd "${MODERN_DIR}" && pnpm --filter '@shimano/db' run pg:stop 2>&1 || true)

# Kill huerfanos restantes.
for p in 3000 3001 5432 9099; do
  if command -v lsof >/dev/null; then
    pids=$(lsof -i TCP:"$p" -sTCP:LISTEN -t 2>/dev/null || true)
    for owner_pid in ${pids}; do
      step "Kill huerfano PID ${owner_pid} (puerto ${p})"
      kill -TERM "${owner_pid}" 2>/dev/null || true
    done
  fi
done

rm -f "${PID_FILE}"
step 'Apagado completo.'
