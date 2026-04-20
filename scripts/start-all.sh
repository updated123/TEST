#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_ROOT="${START_ALL_LOG_ROOT:-${ROOT_DIR}/.deploy-artifacts/start-all}"
RUN_ID="$(date +%Y%m%d-%H%M%S)"
RUN_DIR="${LOG_ROOT}/${RUN_ID}"

WEB_PORT="${START_ALL_WEB_PORT:-3000}"
ZERO_CACHE_PORT="${START_ALL_ZERO_CACHE_PORT:-4848}"
RECEIPT_PORT="${START_ALL_RECEIPT_PORT:-8787}"
# Printed URLs and HTTP probes should use localhost so Better Auth cookies match
# BETTER_AUTH_URL=http://localhost:3000 from local env files.
PUBLIC_HTTP_HOST="${START_ALL_PUBLIC_HTTP_HOST:-localhost}"

START_POSTGRES="${START_ALL_POSTGRES:-1}"
START_MARKDOWN_WORKER="${START_ALL_MARKDOWN_WORKER:-0}"
BUILD_WEB="${START_ALL_BUILD_WEB:-1}"
WAIT_TIMEOUT_SECONDS="${START_ALL_WAIT_TIMEOUT_SECONDS:-120}"
# The production bundle used by start:all should mirror local dev defaults and
# skip signup email OTP unless an operator explicitly opts back in.
START_ALL_USE_SIGNUP_EMAIL_OTP="${START_ALL_USE_SIGNUP_EMAIL_OTP:-0}"

declare -a CHILD_PIDS=()
declare -a CHILD_NAMES=()

log() {
  printf '\n[%s] %s\n' "$1" "$2"
}

fail() {
  printf '\n[error] %s\n' "$1" >&2
  exit 1
}

warn() {
  printf '\n[warn] %s\n' "$1" >&2
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "Missing required command: $1"
}

pid_command() {
  local pid="$1"
  ps -o command= -p "${pid}" 2>/dev/null || true
}

process_cwd() {
  local pid="$1"
  lsof -a -p "${pid}" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1
}

is_repo_owned_process() {
  local pid="$1"
  local command
  local cwd
  command="$(pid_command "${pid}")"
  cwd="$(process_cwd "${pid}")"
  [[ -n "${command}" && "${command}" == *"${ROOT_DIR}"* ]] ||
    [[ -n "${cwd}" && "${cwd}" == "${ROOT_DIR}"* ]]
}

listeners_on_port() {
  local port="$1"
  lsof -tiTCP:"${port}" -sTCP:LISTEN 2>/dev/null | awk '!seen[$0]++' || true
}

stop_repo_owned_listener() {
  local port="$1"
  local pid="$2"
  local command
  command="$(pid_command "${pid}")"
  if [[ -z "${command}" ]]; then
    fail "Port ${port} is in use by PID ${pid}, but its command could not be resolved."
  fi
  if ! is_repo_owned_process "${pid}"; then
    fail "Port ${port} is already in use by a non-repo process: PID ${pid} (${command})"
  fi

  log "ports" "Stopping stale repo-owned listener on ${port}: PID ${pid} (${command})"
  kill "${pid}" >/dev/null 2>&1 || true
  sleep 1
  if kill -0 "${pid}" >/dev/null 2>&1; then
    kill -9 "${pid}" >/dev/null 2>&1 || true
  fi
}

clear_port_conflicts() {
  local port
  for port in "${WEB_PORT}" "${ZERO_CACHE_PORT}" "$((ZERO_CACHE_PORT + 1))" "${RECEIPT_PORT}"; do
    local pids
    pids="$(listeners_on_port "${port}")"
    if [[ -z "${pids}" ]]; then
      continue
    fi
    local pid
    while IFS= read -r pid; do
      [[ -n "${pid}" ]] || continue
      stop_repo_owned_listener "${port}" "${pid}"
    done <<< "${pids}"
  done
}

load_env_file() {
  local file="$1"
  if [[ -f "${file}" ]]; then
    log "env" "Loading ${file}"
    set -a
    # shellcheck disable=SC1090
    source "${file}"
    set +a
  fi
}

load_env_files() {
  # Load repo-local env files first so local development keeps using the checked-in
  # app conventions. Operators can layer one or many extra env files on top.
  load_env_file "${ROOT_DIR}/.env"
  load_env_file "${ROOT_DIR}/.env.local"
  load_env_file "${ROOT_DIR}/apps/start/.env"
  load_env_file "${ROOT_DIR}/apps/start/.env.local"

  if [[ -n "${START_ALL_ENV_FILE:-}" ]]; then
    load_env_file "${START_ALL_ENV_FILE}"
  fi

  if [[ -n "${START_ALL_ENV_FILES:-}" ]]; then
    local raw="${START_ALL_ENV_FILES//,/ }"
    local file
    for file in ${raw}; do
      load_env_file "${file}"
    done
  fi
}

ensure_runtime_defaults() {
  export RECEIPT_REPO_KEY="${RECEIPT_REPO_KEY:-receiptfactory}"
}

preflight() {
  log "preflight" "Validating local runtime dependencies"
  require_cmd bun
  require_cmd curl
  require_cmd python3
  require_cmd lsof
  if [[ "${START_POSTGRES}" != "0" ]]; then
    require_cmd docker
  fi

  mkdir -p "${RUN_DIR}"
  clear_port_conflicts
  if [[ "${VITE_ENABLE_EMBEDDING:-}" == "true" && -z "${QDRANT_URL:-}" ]]; then
    warn "VITE_ENABLE_EMBEDDING=true but QDRANT_URL is empty. The core stack will start, but attachment vector indexing/retrieval remains unavailable until Qdrant is configured."
  fi
}

python_socket_probe() {
  local host="$1"
  local port="$2"
  python3 - "$host" "$port" <<'PY'
import socket
import sys

host = sys.argv[1]
port = int(sys.argv[2])

sock = socket.socket()
sock.settimeout(1.0)
try:
    sock.connect((host, port))
except OSError:
    sys.exit(1)
finally:
    sock.close()
PY
}

postgres_sql_probe() {
  local connection_string="$1"
  bun --eval '
    import { Client } from "pg";

    const connectionString = process.argv[1];
    const client = new Client({ connectionString });

    try {
      await client.connect();
      await client.query("select 1");
      await client.end();
    } catch (error) {
      try {
        await client.end();
      } catch {
        // Ignore close failures while probing readiness.
      }
      process.exit(1);
    }
  ' -- "${connection_string}" >/dev/null 2>&1
}

wait_for_http() {
  local label="$1"
  local url="$2"
  local timeout="${3}"
  local started_at
  started_at="$(date +%s)"

  while true; do
    check_children
    if curl -fsS --max-time 5 "${url}" >/dev/null 2>&1; then
      log "ready" "${label} is ready at ${url}"
      return 0
    fi
    if (( "$(date +%s)" - started_at >= timeout )); then
      fail "Timed out waiting for ${label} at ${url}. Check logs in ${RUN_DIR}"
    fi
    sleep 1
  done
}

wait_for_tcp() {
  local label="$1"
  local host="$2"
  local port="$3"
  local timeout="$4"
  local started_at
  started_at="$(date +%s)"

  while true; do
    check_children
    if python_socket_probe "${host}" "${port}"; then
      log "ready" "${label} accepted TCP on ${host}:${port}"
      return 0
    fi
    if (( "$(date +%s)" - started_at >= timeout )); then
      fail "Timed out waiting for ${label} on ${host}:${port}. Check logs in ${RUN_DIR}"
    fi
    sleep 1
  done
}

wait_for_postgres_sql() {
  local connection_string="$1"
  local timeout="$2"
  local started_at
  started_at="$(date +%s)"

  while true; do
    check_children
    if postgres_sql_probe "${connection_string}"; then
      log "ready" "Postgres accepted SQL connections"
      return 0
    fi
    if (( "$(date +%s)" - started_at >= timeout )); then
      fail "Timed out waiting for Postgres SQL readiness. Check logs in ${RUN_DIR}"
    fi
    sleep 1
  done
}

start_postgres() {
  if [[ "${START_POSTGRES}" == "0" ]]; then
    log "postgres" "Skipping docker-compose Postgres because START_ALL_POSTGRES=0"
    return
  fi

  log "postgres" "Starting local Postgres container"
  (
    cd "${ROOT_DIR}" \
      && docker compose -f docker-compose.postgres.yml up -d postgres
  ) >"${RUN_DIR}/postgres.log" 2>&1

  wait_for_tcp "Postgres" "127.0.0.1" "5432" "${WAIT_TIMEOUT_SECONDS}"
  if [[ -n "${ZERO_UPSTREAM_DB:-}" ]]; then
    wait_for_postgres_sql "${ZERO_UPSTREAM_DB}" "${WAIT_TIMEOUT_SECONDS}"
  fi
}

run_zero_migrations() {
  log "database" "Running Zero migrations"
  (
    cd "${ROOT_DIR}/apps/start"
    bun run zero:migrate
  ) >"${RUN_DIR}/zero-migrate.log" 2>&1
}

prepare_web_runtime() {
  if [[ "${BUILD_WEB}" != "1" && -f "${ROOT_DIR}/apps/start/.output/server/index.mjs" ]]; then
    log "build" "Skipping Receipt web build because START_ALL_BUILD_WEB=${BUILD_WEB}"
    return
  fi

  log "build" "Building Receipt web runtime"
  (
    cd "${ROOT_DIR}/apps/start"
    if [[ "${START_ALL_USE_SIGNUP_EMAIL_OTP}" != "1" ]]; then
      export VITE_DISABLE_EMAIL_VERIFICATION_OTP=1
    fi
    bun run build
  ) >"${RUN_DIR}/receipt-web-build.log" 2>&1
}

spawn_process() {
  local name="$1"
  local workdir="$2"
  local logfile="$3"
  shift 3

  log "start" "Launching ${name}"
  # Each service runs in its own process group entry so the supervisor can keep
  # one log file per child and tear the stack down cleanly on exit.
  (
    cd "${workdir}"
    exec "$@"
  ) >"${logfile}" 2>&1 &

  local pid=$!
  CHILD_PIDS+=("${pid}")
  CHILD_NAMES+=("${name}")
}

start_services() {
  spawn_process \
    "receipt" \
    "${ROOT_DIR}" \
    "${RUN_DIR}/receipt.log" \
    bun run receipt:start

  spawn_process \
    "receipt-zero-cache" \
    "${ROOT_DIR}/apps/start" \
    "${RUN_DIR}/receipt-zero-cache.log" \
    bun run zero-cache

  spawn_process \
    "receipt-web" \
    "${ROOT_DIR}/apps/start" \
    "${RUN_DIR}/receipt-web.log" \
    bun run start

  if [[ "${START_MARKDOWN_WORKER}" == "1" ]]; then
    spawn_process \
      "markdown-worker" \
      "${ROOT_DIR}" \
      "${RUN_DIR}/markdown-worker.log" \
      bun run worker:dev
  fi
}

check_children() {
  local index
  for index in "${!CHILD_PIDS[@]}"; do
    local pid="${CHILD_PIDS[${index}]}"
    if ! kill -0 "${pid}" >/dev/null 2>&1; then
      wait "${pid}" || true
      fail "${CHILD_NAMES[${index}]} exited unexpectedly. Check ${RUN_DIR}/${CHILD_NAMES[${index}]}.log"
    fi
  done
}

cleanup() {
  local exit_code=$?
  trap - EXIT INT TERM

  if ((${#CHILD_PIDS[@]} > 0)); then
    # Forward shutdown to every child because Vite, Zero cache, and Receipt each
    # keep their own long-lived event loops and should not be orphaned.
    log "shutdown" "Stopping child processes"
    local pid
    for pid in "${CHILD_PIDS[@]}"; do
      kill "${pid}" >/dev/null 2>&1 || true
    done
    sleep 1
    for pid in "${CHILD_PIDS[@]}"; do
      kill -9 "${pid}" >/dev/null 2>&1 || true
    done
  fi

  exit "${exit_code}"
}

wait_for_stack() {
  wait_for_http "Receipt" "http://${PUBLIC_HTTP_HOST}:${RECEIPT_PORT}/healthz" "${WAIT_TIMEOUT_SECONDS}"
  wait_for_http "Zero cache" "http://${PUBLIC_HTTP_HOST}:${ZERO_CACHE_PORT}/" "${WAIT_TIMEOUT_SECONDS}"
  wait_for_http "Receipt web" "http://${PUBLIC_HTTP_HOST}:${WEB_PORT}/health" "${WAIT_TIMEOUT_SECONDS}"
}

print_summary() {
  log "ready" "Local stack is up"
  printf 'receipt-web: http://%s:%s\n' "${PUBLIC_HTTP_HOST}" "${WEB_PORT}"
  printf 'receipt-zero-cache: http://%s:%s\n' "${PUBLIC_HTTP_HOST}" "${ZERO_CACHE_PORT}"
  printf 'receipt: http://%s:%s\n' "${PUBLIC_HTTP_HOST}" "${RECEIPT_PORT}"
  printf 'logs: %s\n' "${RUN_DIR}"
  if [[ "${START_MARKDOWN_WORKER}" == "1" ]]; then
    printf 'markdown-worker: started (see %s/markdown-worker.log)\n' "${RUN_DIR}"
  fi
}

main() {
  load_env_files
  ensure_runtime_defaults
  preflight
  trap cleanup EXIT INT TERM
  start_postgres
  run_zero_migrations
  prepare_web_runtime
  start_services
  wait_for_stack
  print_summary

  while true; do
    sleep 2
    check_children
  done
}

main "$@"
