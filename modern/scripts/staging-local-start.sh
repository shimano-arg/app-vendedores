#!/usr/bin/env bash
# staging-local-start.sh - R19 Frente A
#
# Equivalente POSIX de staging-local-start.ps1. Levanta staging local
# reproducible SIN Docker Desktop:
#   1. PostgreSQL 16 embebido
#   2. Migraciones 001-032
#   3. Seed sintetico (NO datos reales)
#   4. Firebase Auth Emulator (puerto 9099) [opcional si firebase CLI ausente]
#   5. Hono API (puerto 3001)
#   6. Next.js dev (puerto 3000)
#
# Prerequisitos: Node 20+, pnpm 9+, Java 11+ (firebase emulator).
#
# Uso:
#   ./modern/scripts/staging-local-start.sh
#
# Apagado limpio:
#   ./modern/scripts/staging-local-stop.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODERN_DIR="$(dirname "${SCRIPT_DIR}")"
REPO_DIR="$(dirname "${MODERN_DIR}")"
PID_FILE="${SCRIPT_DIR}/.staging-local.pids"
LOG_DIR="${SCRIPT_DIR}/logs"
mkdir -p "${LOG_DIR}"

PG_PORT=5432
AUTH_PORT=9099
API_PORT=3001
WEB_PORT=3000

export NODE_ENV=development
export APP_ENV=dev
export AUTH_MODE=emulator
export AUTH_PROVIDER=test
export POSTGRES_HOST=127.0.0.1
export POSTGRES_PORT=${PG_PORT}
export POSTGRES_DB=shimano_vendedores
export POSTGRES_USER=postgres
export POSTGRES_PASSWORD=change_me_local_only
export API_PORT=${API_PORT}
export API_HOST=127.0.0.1
export API_CORS_ORIGIN="http://localhost:${WEB_PORT}"
export FIREBASE_AUTH_EMULATOR_HOST="127.0.0.1:${AUTH_PORT}"
export GCLOUD_PROJECT=shimano-vendedores-local-demo
export NEXT_PUBLIC_API_BASE_URL="http://localhost:${API_PORT}"
export NEXT_PUBLIC_APP_ENV=dev
export NEXT_PUBLIC_WEB_URL="http://localhost:${WEB_PORT}"
export API_BASE_URL="http://localhost:${API_PORT}"
# R20 Frente A: variables que el client-side necesita para conectarse al
# Firebase Auth Emulator en lugar de prod.
export NEXT_PUBLIC_AUTH_EMULATOR_HOST="127.0.0.1:${AUTH_PORT}"
export NEXT_PUBLIC_FIREBASE_PROJECT_ID=shimano-vendedores-local-demo
export NEXT_PUBLIC_FIREBASE_API_KEY=fake-api-key

step() { printf '\033[36m[staging-local] %s\033[0m\n' "$*"; }
ok()   { printf '\033[32m[staging-local] OK %s\033[0m\n' "$*"; }
warn() { printf '\033[33m[staging-local] WARN %s\033[0m\n' "$*"; }
fail() { printf '\033[31m[staging-local] FAIL %s\033[0m\n' "$*" >&2; }

# ---------------------------------------------------------------------
# Pre-checks
# ---------------------------------------------------------------------
step 'Pre-checks: node + pnpm + java'
command -v node >/dev/null || { fail 'node no encontrado'; exit 1; }
command -v pnpm >/dev/null || { fail 'pnpm no encontrado'; exit 1; }
ok "node $(node --version)"
ok "pnpm $(pnpm --version)"
if ! command -v java >/dev/null; then
  fail 'java no encontrado (requerido para Firebase emulator)'
  exit 1
fi
ok "$(java -version 2>&1 | head -1)"

if command -v firebase >/dev/null; then
  SKIP_EMULATOR=0
  ok "firebase CLI $(firebase --version 2>&1 | head -1)"
else
  SKIP_EMULATOR=1
  warn 'firebase CLI ausente - auth emulator se saltea (no podras loguearte).'
fi

# ---------------------------------------------------------------------
# Puertos libres?
# ---------------------------------------------------------------------
port_in_use() {
  local p=$1
  if command -v lsof >/dev/null; then
    lsof -i TCP:"$p" -sTCP:LISTEN -t >/dev/null 2>&1
  else
    # fallback: ss / netstat
    (ss -lnt 2>/dev/null || netstat -lnt 2>/dev/null) | awk '{print $4}' | grep -E "[.:]${p}$" -q
  fi
}

for p in "${PG_PORT}" "${API_PORT}" "${WEB_PORT}"; do
  if port_in_use "$p"; then
    fail "Puerto $p ocupado. Correr staging-local-stop.sh o liberar."
    exit 1
  fi
done

# ---------------------------------------------------------------------
# PIDs tracker
# ---------------------------------------------------------------------
: > "${PID_FILE}"
register_pid() { printf '%s=%s\n' "$1" "$2" >> "${PID_FILE}"; }

# ---------------------------------------------------------------------
# 0) Build workspace packages (shared + db) para que tsx watch resuelva
#    @shimano/shared y @shimano/db via dist/. Idempotente.
# ---------------------------------------------------------------------
step 'Building workspace packages (@shimano/shared + @shimano/db)...'
if ! (cd "${MODERN_DIR}" && pnpm --filter '@shimano/shared' --filter '@shimano/db' build >/dev/null 2>&1); then
  fail 'Workspace package build fallo'
  exit 1
fi
ok 'Workspace packages compilados'

# ---------------------------------------------------------------------
# 1) Postgres
# ---------------------------------------------------------------------
step 'Arrancando Postgres embebido (16.16 UTF8/locale=C)...'
(
  cd "${MODERN_DIR}"
  pnpm --filter '@shimano/db' run pg:start >"${LOG_DIR}/pg.log" 2>&1 &
  echo $! > "${LOG_DIR}/pg.pidfile"
)
PG_PID=$(cat "${LOG_DIR}/pg.pidfile")
register_pid postgres "${PG_PID}"

PG_READY=0
for i in $(seq 1 40); do
  sleep 1.5
  if grep -q 'ready to accept connections' "${LOG_DIR}/pg.log" 2>/dev/null; then
    PG_READY=1
    break
  fi
done
if [ "${PG_READY}" -ne 1 ]; then
  fail 'Postgres no arranco en 60s. Revisar logs/pg.log'
  exit 1
fi
ok "Postgres listo en 127.0.0.1:${PG_PORT}"

# ---------------------------------------------------------------------
# 2) Migraciones
# ---------------------------------------------------------------------
step 'Aplicando migraciones 001-032...'
(cd "${MODERN_DIR}" && pnpm --filter '@shimano/db' run migrate) || { fail 'Migraciones fallaron'; exit 1; }
ok 'Migraciones aplicadas'

# ---------------------------------------------------------------------
# 3) Seed sintetico
# ---------------------------------------------------------------------
step 'Sembrando dataset sintetico (NO datos reales)...'
if (cd "${MODERN_DIR}" && pnpm --filter '@shimano/db' exec tsx "${SCRIPT_DIR}/staging-seed-synthetic.ts"); then
  ok 'Seed sintetico OK'
else
  warn 'Seed fallo o ya corrio (idempotente). Continuo.'
fi

# ---------------------------------------------------------------------
# 4) Firebase Auth Emulator (opcional)
# ---------------------------------------------------------------------
if [ "${SKIP_EMULATOR}" -eq 0 ]; then
  step "Arrancando Firebase Auth Emulator en :${AUTH_PORT}..."
  (
    cd "${REPO_DIR}"
    firebase emulators:start --only auth --project shimano-vendedores-local-demo \
      >"${LOG_DIR}/auth-emulator.log" 2>&1 &
    echo $! > "${LOG_DIR}/auth-emulator.pidfile"
  )
  AUTH_PID=$(cat "${LOG_DIR}/auth-emulator.pidfile")
  register_pid auth-emulator "${AUTH_PID}"

  AUTH_READY=0
  for i in $(seq 1 30); do
    sleep 1.5
    if curl -sf "http://127.0.0.1:${AUTH_PORT}/" >/dev/null 2>&1; then
      AUTH_READY=1
      break
    fi
  done
  if [ "${AUTH_READY}" -eq 1 ]; then
    ok "Auth emulator listo en 127.0.0.1:${AUTH_PORT}"
  else
    warn 'Auth emulator no respondio en 45s. API seguira.'
  fi
fi

# ---------------------------------------------------------------------
# 5) Hono API
# ---------------------------------------------------------------------
step "Arrancando Hono API en :${API_PORT}..."
(
  cd "${MODERN_DIR}"
  pnpm --filter '@shimano/api' run dev >"${LOG_DIR}/api.log" 2>&1 &
  echo $! > "${LOG_DIR}/api.pidfile"
)
API_PID=$(cat "${LOG_DIR}/api.pidfile")
register_pid api "${API_PID}"

API_READY=0
for i in $(seq 1 40); do
  sleep 1.5
  if curl -sf "http://127.0.0.1:${API_PORT}/api/health" >/dev/null 2>&1; then
    API_READY=1
    break
  fi
done
if [ "${API_READY}" -ne 1 ]; then
  fail 'API no respondio /api/health en 60s. Revisar logs/api.log'
  exit 1
fi
ok "API listo: http://localhost:${API_PORT}/api/health"

# ---------------------------------------------------------------------
# 6) Next.js dev
# ---------------------------------------------------------------------
step "Arrancando Next.js dev en :${WEB_PORT}..."
(
  cd "${MODERN_DIR}"
  pnpm --filter '@shimano/web' run dev >"${LOG_DIR}/web.log" 2>&1 &
  echo $! > "${LOG_DIR}/web.pidfile"
)
WEB_PID=$(cat "${LOG_DIR}/web.pidfile")
register_pid web "${WEB_PID}"

WEB_READY=0
for i in $(seq 1 60); do
  sleep 2
  if curl -sf -m 2 "http://127.0.0.1:${WEB_PORT}/" >/dev/null 2>&1; then
    WEB_READY=1
    break
  fi
done
if [ "${WEB_READY}" -eq 1 ]; then
  ok "Web listo: http://localhost:${WEB_PORT}"
else
  warn 'Web no respondio en 120s. Revisar logs/web.log (Next compila la primera vez).'
fi

# ---------------------------------------------------------------------
# Health checks post-arranque
# ---------------------------------------------------------------------
step 'Health checks:'
HEALTH_JSON=$(curl -sf "http://127.0.0.1:${API_PORT}/api/health" 2>/dev/null || echo '{"error":"fail"}')
echo "  GET /api/health -> ${HEALTH_JSON}"

cat <<EOF

============================================================
  STAGING LOCAL ARRIBA
============================================================
  Web UI    : http://localhost:${WEB_PORT}
  API       : http://localhost:${API_PORT}
  Health    : http://localhost:${API_PORT}/api/health
EOF
if [ "${SKIP_EMULATOR}" -eq 0 ]; then
  echo "  Auth emu  : http://127.0.0.1:${AUTH_PORT}"
fi
cat <<EOF
  Postgres  : 127.0.0.1:${PG_PORT} db=shimano_vendedores

  Crear usuario propietario + idToken:
    pnpm staging:local:create-user

  Apagado limpio:
    pnpm staging:local:stop

  Logs: ${LOG_DIR}
  PIDs: ${PID_FILE}
============================================================
EOF
