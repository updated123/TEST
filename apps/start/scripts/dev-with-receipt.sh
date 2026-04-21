#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT_DIR="$(cd "${APP_DIR}/../.." && pwd)"
WEB_PORT="${PORT:-3000}"
RECEIPT_PORT="${RECEIPT_PORT:-8787}"
ZERO_CACHE_URL="${VITE_ZERO_CACHE_URL:-http://localhost:4848}"

declare -a CHILD_PIDS=()
declare -a CHILD_NAMES=()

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
