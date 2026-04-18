#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_ROOT="${VALIDATE_STACK_LOG_ROOT:-${ROOT_DIR}/.deploy-artifacts/validate-stack}"
RUN_ID="$(date +%Y%m%d-%H%M%S)"
RUN_DIR="${LOG_ROOT}/${RUN_ID}"

WEB_PORT="${START_ALL_WEB_PORT:-3000}"
ZERO_CACHE_PORT="${START_ALL_ZERO_CACHE_PORT:-4848}"
RECEIPT_PORT="${START_ALL_RECEIPT_PORT:-8787}"
WAIT_TIMEOUT_SECONDS="${VALIDATE_STACK_WAIT_TIMEOUT_SECONDS:-120}"

WEB_BASE_URL="${VALIDATE_STACK_WEB_URL:-http://127.0.0.1:${WEB_PORT}}"
ZERO_CACHE_BASE_URL="${VALIDATE_STACK_ZERO_CACHE_URL:-http://127.0.0.1:${ZERO_CACHE_PORT}}"
RECEIPT_BASE_URL="${VALIDATE_STACK_RECEIPT_URL:-http://127.0.0.1:${RECEIPT_PORT}}"

START_STACK="${VALIDATE_STACK_START:-0}"
RUN_FACTORY_OBJECTIVE="${VALIDATE_STACK_FACTORY_RUN:-0}"
CHAT_SMOKE_MODE="${VALIDATE_STACK_CHAT_SMOKE:-auto}"

STACK_PID=""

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
  # The validation flow mirrors the stack bootstrap precedence so local checks
  # and optional auto-start see the same credentials and runtime settings.
  load_env_file "${ROOT_DIR}/.env"
  load_env_file "${ROOT_DIR}/.env.local"
  load_env_file "${ROOT_DIR}/apps/start/.env"
  load_env_file "${ROOT_DIR}/apps/start/.env.local"

  if [[ -n "${START_ALL_ENV_FILE:-}" ]]; then
    load_env_file "${START_ALL_ENV_FILE}"
  fi
  if [[ -n "${VALIDATE_STACK_ENV_FILE:-}" ]]; then
    load_env_file "${VALIDATE_STACK_ENV_FILE}"
  fi

  local env_files="${START_ALL_ENV_FILES:-}"
  if [[ -n "${VALIDATE_STACK_ENV_FILES:-}" ]]; then
    env_files="${env_files},${VALIDATE_STACK_ENV_FILES}"
  fi
  if [[ -n "${env_files}" ]]; then
    local raw="${env_files//,/ }"
    local file
    for file in ${raw}; do
      [[ -n "${file}" ]] || continue
      load_env_file "${file}"
    done
  fi
}

ensure_runtime_defaults() {
  export RECEIPT_REPO_KEY="${RECEIPT_REPO_KEY:-receiptfactory}"
}

wait_for_http() {
  local label="$1"
  local url="$2"
  local started_at
  started_at="$(date +%s)"

  while true; do
    if curl -fsS --max-time 5 "${url}" >/dev/null 2>&1; then
      log "ready" "${label} responded at ${url}"
      return 0
    fi
    if [[ -n "${STACK_PID}" ]] && ! kill -0 "${STACK_PID}" >/dev/null 2>&1; then
      fail "Background start-all exited before ${label} became ready. Check ${RUN_DIR}/start-all.log"
    fi
    if (( "$(date +%s)" - started_at >= WAIT_TIMEOUT_SECONDS )); then
      fail "Timed out waiting for ${label} at ${url}"
    fi
    sleep 1
  done
}

record_http_check() {
  local label="$1"
  local url="$2"
  local outfile="$3"
  local status
  status="$(curl -sS -o "${outfile}" -w '%{http_code}' --max-time 10 "${url}")"
  [[ "${status}" == "200" ]] || fail "${label} returned HTTP ${status} from ${url}"
  log "check" "${label} returned 200"
}

record_http_check_allow_redirect() {
  local label="$1"
  local url="$2"
  local outfile="$3"
  local status
  status="$(curl -sS -L -o "${outfile}" -w '%{http_code}' --max-time 10 "${url}")"
  [[ "${status}" == "200" ]] || fail "${label} returned HTTP ${status} from ${url}"
  log "check" "${label} returned 200"
}

cleanup() {
  local exit_code=$?
  trap - EXIT INT TERM
  if [[ -n "${STACK_PID}" ]] && kill -0 "${STACK_PID}" >/dev/null 2>&1; then
    log "shutdown" "Stopping background start-all supervisor"
    kill "${STACK_PID}" >/dev/null 2>&1 || true
    wait "${STACK_PID}" >/dev/null 2>&1 || true
  fi
  exit "${exit_code}"
}

start_stack_if_requested() {
  if [[ "${START_STACK}" != "1" ]]; then
    return
  fi

  log "start" "Launching scripts/start-all.sh in the background"
  (
    cd "${ROOT_DIR}"
    exec bash ./scripts/start-all.sh
  ) >"${RUN_DIR}/start-all.log" 2>&1 &
  STACK_PID=$!
}

require_validation_prereqs() {
  require_cmd bun
  require_cmd curl
  require_cmd python3
  require_cmd mktemp
  [[ -x "${ROOT_DIR}/.receipt/bin/receipt" ]] || fail "Receipt CLI wrapper is missing at .receipt/bin/receipt"
  [[ -n "${OPENAI_API_KEY:-}" ]] || fail "OPENAI_API_KEY is required because receipt doctor enforces it for readiness validation"
}

run_doctor() {
  log "doctor" "Running receipt doctor"
  (
    cd "${ROOT_DIR}"
    ./.receipt/bin/receipt doctor --json
  ) >"${RUN_DIR}/receipt-doctor.json"
}

run_codex_probe() {
  log "probe" "Running codex probe with a file-read token challenge"

  local token token_file prompt report_json
  token="$(python3 - <<'PY'
import secrets
print(secrets.token_hex(12))
PY
)"
  token_file="${RUN_DIR}/codex-probe-token.txt"
  printf '%s' "${token}" >"${token_file}"
  prompt="Read the file at ${token_file} and reply with exactly its contents. Do not add punctuation, whitespace, or commentary."
  report_json="${RUN_DIR}/codex-probe.json"

  (
    cd "${ROOT_DIR}"
    ./.receipt/bin/receipt factory codex-probe --mode both --prompt "${prompt}" --json
  ) >"${report_json}"

  python3 - "${report_json}" "${token}" <<'PY'
import json
import pathlib
import sys

report_path = pathlib.Path(sys.argv[1])
expected = sys.argv[2]
report = json.loads(report_path.read_text())
if not report.get("ok"):
    raise SystemExit("codex probe reported ok=false")

for mode in ("direct", "queue"):
    run = report.get(mode)
    if not run:
      raise SystemExit(f"codex probe missing {mode} result")
    if run.get("finalStatus") != "completed":
      raise SystemExit(f"{mode} probe did not complete successfully")
    artifact_path = pathlib.Path(run["artifacts"]["lastMessagePath"])
    actual = artifact_path.read_text().strip()
    if actual != expected:
      raise SystemExit(f"{mode} probe returned {actual!r}, expected {expected!r}")
PY
}

run_factory_objective() {
  if [[ "${RUN_FACTORY_OBJECTIVE}" != "1" ]]; then
    log "factory" "Skipping receipt factory run because VALIDATE_STACK_FACTORY_RUN=${RUN_FACTORY_OBJECTIVE}"
    return
  fi

  log "factory" "Running a non-mutating investigation objective"
  local run_json objective_id
  run_json="${RUN_DIR}/factory-run.json"

  (
    cd "${ROOT_DIR}"
    ./.receipt/bin/receipt factory run \
      --objective-mode investigation \
      --prompt "Inspect the current repository state and summarize one concrete sign that the local Receipt stack is validation-ready. Do not modify files." \
      --json
  ) >"${run_json}"

objective_id="$(
    python3 - "${run_json}" <<'PY'
import json
import sys

payload = json.load(open(sys.argv[1]))
objective_id = payload.get("objectiveId")
data = payload.get("data") or {}
status = (
    payload.get("status")
    or data.get("status")
    or data.get("objectiveStatus")
    or ((data.get("completion") or {}).get("status"))
)
completed_report = bool(data.get("report") or data.get("reports"))
if not objective_id:
    raise SystemExit("factory run output did not include objectiveId")
if status in {"failed", "blocked", "canceled"}:
    raise SystemExit(f"factory run finished with status {status!r}")
if status not in {None, "completed"} and not completed_report:
    raise SystemExit(f"factory run returned non-terminal status: {status!r}")
if status is None and not completed_report:
    raise SystemExit("factory run did not include a terminal status or completed report payload")
print(objective_id)
PY
  )"

  (
    cd "${ROOT_DIR}"
    ./.receipt/bin/receipt factory investigate "${objective_id}" --json
  ) >"${RUN_DIR}/factory-investigate.json"
}

resolve_chat_smoke_model() {
  if [[ -n "${VALIDATE_STACK_CHAT_MODEL:-}" ]]; then
    printf '%s\n' "${VALIDATE_STACK_CHAT_MODEL}"
    return
  fi
  if [[ -n "${AI_GATEWAY_API_KEY:-}" ]]; then
    printf 'openai/gpt-5-mini\n'
    return
  fi
  return 1
}

run_chat_smoke() {
  local email="${VALIDATE_STACK_CHAT_EMAIL:-${DEPLOY_SMOKE_EMAIL:-}}"
  local password="${VALIDATE_STACK_CHAT_PASSWORD:-${DEPLOY_SMOKE_PASSWORD:-}}"
  local setup_token="${SELF_HOSTED_SETUP_TOKEN:-}"

  if [[ "${CHAT_SMOKE_MODE}" == "0" ]]; then
    log "chat" "Skipping authenticated chat smoke because VALIDATE_STACK_CHAT_SMOKE=0"
    return
  fi

  if [[ -z "${email}" || -z "${password}" || -z "${setup_token}" ]]; then
    if [[ "${CHAT_SMOKE_MODE}" == "1" ]]; then
      fail "Authenticated chat smoke requested, but VALIDATE_STACK_CHAT_EMAIL/VALIDATE_STACK_CHAT_PASSWORD/SELF_HOSTED_SETUP_TOKEN are incomplete"
    fi
    warn "Skipping authenticated chat smoke because credentials or SELF_HOSTED_SETUP_TOKEN are missing"
    return
  fi

  log "chat" "Running authenticated /api/chat smoke"
  local cookie_jar headers_file auth_body chat_status smoke_model
  cookie_jar="$(mktemp "${RUN_DIR}/chat-cookie.XXXXXX")"
  headers_file="$(mktemp "${RUN_DIR}/chat-headers.XXXXXX")"
  if ! smoke_model="$(resolve_chat_smoke_model)"; then
    rm -f "${cookie_jar}" "${headers_file}"
    if [[ "${CHAT_SMOKE_MODE}" == "1" ]]; then
      fail "Authenticated chat smoke requires AI_GATEWAY_API_KEY or VALIDATE_STACK_CHAT_MODEL."
    fi
    warn "Skipping authenticated chat smoke because no gateway-backed smoke model could be resolved"
    return
  fi

  auth_body="$(
    curl -fsSL -c "${cookie_jar}" -D "${headers_file}" \
      -H 'Content-Type: application/json' \
      -H "x-receipt-setup-token: ${setup_token}" \
      -X POST \
      "${WEB_BASE_URL}/api/auth/sign-in/email" \
      -d "{\"email\":\"${email}\",\"password\":\"${password}\"}"
  )"
  [[ -n "${auth_body}" ]] || fail "Authentication smoke returned an empty response"

  chat_status="$(
    curl -sS -o "${RUN_DIR}/chat-smoke-response.txt" -w '%{http_code}' -b "${cookie_jar}" \
      -H 'Content-Type: application/json' \
      -X POST \
      "${WEB_BASE_URL}/api/chat" \
      -d "{\"message\":\"validation smoke test\",\"threadId\":null,\"model\":\"${smoke_model}\"}"
  )"

  rm -f "${cookie_jar}" "${headers_file}"
  [[ "${chat_status}" == "200" ]] || fail "Authenticated /api/chat smoke failed with status ${chat_status}"
}

print_summary() {
  log "done" "Validation completed"
  printf 'artifacts: %s\n' "${RUN_DIR}"
  printf 'doctor: %s\n' "${RUN_DIR}/receipt-doctor.json"
  printf 'codex-probe: %s\n' "${RUN_DIR}/codex-probe.json"
  if [[ "${RUN_FACTORY_OBJECTIVE}" == "1" ]]; then
    printf 'factory-run: %s\n' "${RUN_DIR}/factory-run.json"
    printf 'factory-investigate: %s\n' "${RUN_DIR}/factory-investigate.json"
  fi
}

show_help() {
  cat <<'EOF'
Usage: bash ./scripts/validate-stack.sh

Environment:
  VALIDATE_STACK_START=1              Start scripts/start-all.sh in the background before validating.
  VALIDATE_STACK_ENV_FILE=/path       Extra env file loaded after repo/app defaults.
  VALIDATE_STACK_ENV_FILES=a,b        Comma-separated extra env files loaded last.
  VALIDATE_STACK_FACTORY_RUN=0|1      Skip or enable receipt factory run / investigate evidence capture (default 0).
  VALIDATE_STACK_CHAT_SMOKE=0|1|auto  Disable, require, or opportunistically run authenticated /api/chat smoke.
  VALIDATE_STACK_CHAT_EMAIL=...       Email used for authenticated chat smoke.
  VALIDATE_STACK_CHAT_PASSWORD=...    Password used for authenticated chat smoke.
  VALIDATE_STACK_CHAT_MODEL=...       Explicit model for authenticated chat smoke.
EOF
}

main() {
  if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
    show_help
    return 0
  fi

  mkdir -p "${RUN_DIR}"
  load_env_files
  ensure_runtime_defaults
  require_validation_prereqs
  trap cleanup EXIT INT TERM

  start_stack_if_requested

  wait_for_http "web" "${WEB_BASE_URL}/health"
  wait_for_http "zero-cache" "${ZERO_CACHE_BASE_URL}/"
  wait_for_http "receipt health" "${RECEIPT_BASE_URL}/healthz"

  record_http_check "web health" "${WEB_BASE_URL}/health" "${RUN_DIR}/web-health.json"
  record_http_check "zero-cache" "${ZERO_CACHE_BASE_URL}/" "${RUN_DIR}/zero-cache-health.json"
  record_http_check "receipt health" "${RECEIPT_BASE_URL}/healthz" "${RUN_DIR}/receipt-health.json"
  record_http_check_allow_redirect "app sign-in route" "${WEB_BASE_URL}/auth/sign-in" "${RUN_DIR}/app-sign-in.html"
  record_http_check "receipt browser" "${RECEIPT_BASE_URL}/receipt" "${RUN_DIR}/receipt-browser.html"
  record_http_check "factory" "${RECEIPT_BASE_URL}/factory" "${RUN_DIR}/factory.html"

  run_doctor
  run_codex_probe
  run_factory_objective
  run_chat_smoke
  print_summary
}

main "$@"
