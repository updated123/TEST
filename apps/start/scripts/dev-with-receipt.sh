#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT_DIR="$(cd "${APP_DIR}/../.." && pwd)"
WEB_PORT="${PORT:-3000}"
RECEIPT_PORT="${RECEIPT_PORT:-8787}"
ZERO_CACHE_URL="${VITE_ZERO_CACHE_URL:-http://localhost:4848}"
# Primary sync port from URL; zero-cache also binds replica-monitor on primary+1
# (same convention as scripts/start-all.sh).
ZERO_CACHE_PRIMARY_PORT="${ZERO_CACHE_URL##*:}"
DEVTOOLS_PORT="${TANSTACK_DEVTOOLS_PORT:-42069}"

declare -a CHILD_PIDS=()
declare -a CHILD_NAMES=()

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

  if [[ -z "${command}" ]] || ! is_repo_owned_process "${pid}"; then
    printf '[dev] Port %s is already in use by PID %s outside this repo; stop it or change the port.\n' "${port}" "${pid}" >&2
    return 1
  fi

  printf '[dev] Stopping stale repo-owned listener on port %s: PID %s\n' "${port}" "${pid}" >&2
  kill "${pid}" >/dev/null 2>&1 || true
  sleep 1
  if kill -0 "${pid}" >/dev/null 2>&1; then
    kill -9 "${pid}" >/dev/null 2>&1 || true
  fi
}

clear_port_conflicts() {
  local port
  for port in "${WEB_PORT}" "${RECEIPT_PORT}" "${DEVTOOLS_PORT}" "${ZERO_CACHE_PRIMARY_PORT}" "$((ZERO_CACHE_PRIMARY_PORT + 1))"; do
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
    set -a
    # shellcheck disable=SC1090
    source "${file}"
    set +a
  fi
}

cleanup() {
  local exit_code=$?
  trap - EXIT INT TERM
  if ((${#CHILD_PIDS[@]} > 0)); then
    local pid
    for pid in "${CHILD_PIDS[@]}"; do
      kill "${pid}" >/dev/null 2>&1 || true
    done
    wait "${CHILD_PIDS[@]}" >/dev/null 2>&1 || true
  fi
  exit "${exit_code}"
}

monitor_children() {
  while true; do
    local index
    for index in "${!CHILD_PIDS[@]}"; do
      local pid="${CHILD_PIDS[${index}]}"
      if ! kill -0 "${pid}" >/dev/null 2>&1; then
        wait "${pid}" || true
        printf '\n[dev] %s exited\n' "${CHILD_NAMES[${index}]}" >&2
        return 1
      fi
    done
    sleep 1
  done
}

load_env_file "${ROOT_DIR}/.env"
load_env_file "${ROOT_DIR}/.env.local"
load_env_file "${APP_DIR}/.env"
load_env_file "${APP_DIR}/.env.local"
clear_port_conflicts

export RECEIPT_REPO_KEY="${RECEIPT_REPO_KEY:-receiptfactory}"

# The browser talks to the app on port 3000, but Zero still needs its local
# sync cache process for live queries and mutations. Starting it here keeps the
# app-level dev command aligned with the documented root dev environment.
(
  cd "${APP_DIR}"
  exec bun run zero-cache
) &
zero_cache_pid=$!
CHILD_PIDS+=("${zero_cache_pid}")
CHILD_NAMES+=("zero cache")

export PORT="${RECEIPT_PORT}"

# The Start app remains the only browser entrypoint. Receipt still runs as a
# local worker/runtime process so Codex jobs, queue state, and projection
# mirroring use the same environment as the web server.
(
  cd "${ROOT_DIR}"
  exec bun run receipt:dev
) &
receipt_pid=$!
CHILD_PIDS+=("${receipt_pid}")
CHILD_NAMES+=("receipt runtime")

unset PORT
export RECEIPT_SERVER_URL="${RECEIPT_SERVER_URL:-http://localhost:${RECEIPT_PORT}}"
export RECEIPT_CONNECT_GATEWAY_URL="${RECEIPT_CONNECT_GATEWAY_URL:-http://localhost:${RECEIPT_PORT}}"
export VITE_ZERO_CACHE_URL="${ZERO_CACHE_URL}"

(
  cd "${APP_DIR}"
  exec bun --bun vite dev --port "${WEB_PORT}"
) &
web_pid=$!
CHILD_PIDS+=("${web_pid}")
CHILD_NAMES+=("receipt web")

trap cleanup EXIT INT TERM
monitor_children
