#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOY_ENV_FILE="${DEPLOY_ENV_FILE:-${ROOT_DIR}/deploy/production.env}"

RAILWAY_BIN=(npx -y @railway/cli)
WRANGLER_BIN=(bunx wrangler)

export ROOT_DIR

normalize_public_url() {
  local value="$1"
  if [[ "${value}" =~ ^https?:// ]]; then
    printf '%s\n' "${value}"
  else
    printf 'https://%s\n' "${value}"
  fi
}

log() {
  printf '\n[%s] %s\n' "$1" "$2"
}

fail() {
  printf '\n[error] %s\n' "$1" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "Missing required command: $1"
}

load_deploy_env() {
  if [[ -f "${DEPLOY_ENV_FILE}" ]]; then
    log "env" "Loading ${DEPLOY_ENV_FILE}"
    set -a
    # shellcheck disable=SC1090
    source "${DEPLOY_ENV_FILE}"
    set +a
  else
    log "env" "No deploy env file found at ${DEPLOY_ENV_FILE}; relying on exported environment"
  fi
}

ensure_runtime_defaults() {
  export RECEIPT_REPO_KEY="${RECEIPT_REPO_KEY:-receiptfactory}"
}

require_var() {
  local name="$1"
  [[ -n "${!name:-}" ]] || fail "Missing required environment variable: ${name}"
}

require_any_var() {
  local description="$1"
  shift
  local name
  for name in "$@"; do
    if [[ -n "${!name:-}" ]]; then
      return 0
    fi
  done
  fail "Missing required environment variable for ${description}: one of $*"
}

validate_upload_storage_env() {
  local provider="${UPLOAD_STORAGE_PROVIDER:-s3_compatible}"
  case "${provider}" in
    s3|s3_compatible|railway|railway_s3)
      export UPLOAD_STORAGE_PROVIDER="s3_compatible"
      require_var S3_ENDPOINT
      require_var S3_ACCESS_KEY_ID
      require_var S3_SECRET_ACCESS_KEY
      require_var S3_BUCKET_NAME
      ;;
    cloudflare_r2|r2)
      export UPLOAD_STORAGE_PROVIDER="cloudflare_r2"
      require_var R2_ACCOUNT_ID
      require_var R2_ACCESS_KEY_ID
      require_var R2_SECRET_ACCESS_KEY
      require_var R2_BUCKET_NAME
      require_var R2_PUBLIC_BASE_URL
      ;;
    *)
      fail "Unsupported UPLOAD_STORAGE_PROVIDER=${provider}"
      ;;
  esac
}

preflight() {
  log "preflight" "Validating local toolchain and required secrets"

  export RAILWAY_API_TOKEN="${RAILWAY_API_TOKEN:-${RAILWAY_TOKEN:-}}"

  require_cmd bun
  require_cmd node
  require_cmd npx
  require_cmd curl
  require_cmd python3

  require_var RAILWAY_TOKEN
  require_var RAILWAY_PROJECT_ID
  require_var RAILWAY_ENVIRONMENT_NAME
  require_var CLOUDFLARE_API_TOKEN
  require_var CLOUDFLARE_ACCOUNT_ID
  require_var CF_MARKDOWN_WORKER_TOKEN
  require_var BETTER_AUTH_SECRET
  require_var SELF_HOSTED_SETUP_TOKEN
  require_any_var "Receipt model access" AI_GATEWAY_API_KEY OPENAI_API_KEY ANTHROPIC_API_KEY
  validate_upload_storage_env

  if [[ "${SKIP_DOCKER_VALIDATION:-0}" != "1" ]]; then
    require_cmd docker
  fi

  "${RAILWAY_BIN[@]}" --version >/dev/null
  (cd "${ROOT_DIR}/workers/markdown-converter" && "${WRANGLER_BIN[@]}" --version >/dev/null)
}

build_validation() {
  log "build" "Running workspace build validation"
  (cd "${ROOT_DIR}" && bun run receipt:build)
  (cd "${ROOT_DIR}" && bun run build)

  if [[ "${SKIP_DOCKER_VALIDATION:-0}" == "1" ]]; then
    log "build" "Skipping local Docker validation because SKIP_DOCKER_VALIDATION=1"
    return
  fi

  log "build" "Building Docker images locally"
  docker build \
    --build-arg "VITE_BETTER_AUTH_URL=${RECEIPT_WEB_PUBLIC_URL:-https://example.invalid}" \
    --build-arg "VITE_ZERO_CACHE_URL=${RECEIPT_ZERO_CACHE_PUBLIC_URL:-https://zero.example.invalid}" \
    -f "${ROOT_DIR}/deploy/Dockerfile.receipt-web" \
    "${ROOT_DIR}" \
    -t receipt-web:deploy-check >/dev/null
  docker build -f "${ROOT_DIR}/deploy/Dockerfile.receipt-zero-cache" "${ROOT_DIR}" -t receipt-zero-cache:deploy-check >/dev/null
  docker build --build-arg "CODEX_VERSION=${CODEX_VERSION:-0.116.0}" -f "${ROOT_DIR}/deploy/Dockerfile.receipt" "${ROOT_DIR}" -t receipt:deploy-check >/dev/null
}

railway() {
  (cd "${ROOT_DIR}" && "${RAILWAY_BIN[@]}" "$@")
}

railway_link_context() {
  log "railway" "Linking project ${RAILWAY_PROJECT_ID} / environment ${RAILWAY_ENVIRONMENT_NAME}"
  railway project link --project "${RAILWAY_PROJECT_ID}" --environment "${RAILWAY_ENVIRONMENT_NAME}" >/dev/null
  railway environment link "${RAILWAY_ENVIRONMENT_NAME}" >/dev/null
}

service_exists() {
  railway variable list --service "$1" --environment "${RAILWAY_ENVIRONMENT_NAME}" --json >/dev/null 2>&1
}

ensure_service() {
  local name="$1"
  local kind="${2:-app}"

  if service_exists "${name}"; then
    log "railway" "Reusing service ${name}"
    return
  fi

  log "railway" "Creating service ${name}"
  if [[ "${kind}" == "postgres" || "${kind}" == "redis" ]]; then
    railway add --database "${kind}" --service "${name}" --json >/dev/null
  else
    railway add --service "${name}" --json >/dev/null
  fi
}

read_json_value() {
  local json_input="$1"
  local expression="$2"
  python3 - "$expression" <<'PY' <<<"${json_input}"
import json
import sys

expr = sys.argv[1]
data = json.load(sys.stdin)

def flatten(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from flatten(child)
    elif isinstance(value, list):
        for item in value:
            yield from flatten(item)

if expr == "first_domain":
    for item in flatten(data):
        for key in ("domain", "hostname", "url"):
            value = item.get(key)
            if isinstance(value, str) and value:
                print(value)
                sys.exit(0)
    sys.exit(1)

if expr.startswith("volume_mount:"):
    target = expr.split(":", 1)[1]
    for item in flatten(data):
        mount = item.get("mountPath") or item.get("mount_path")
        if mount == target:
            print(item.get("name") or item.get("id") or target)
            sys.exit(0)
    sys.exit(1)

raise SystemExit(1)
PY
}

ensure_generated_domain() {
  local service="$1"
  local current="${2:-}"
  if [[ -n "${current}" ]]; then
    normalize_public_url "${current}"
    return
  fi

  local json_output
  json_output="$(railway domain --service "${service}" --json)"
  local extracted
  extracted="$(read_json_value "${json_output}" first_domain || true)"
  [[ -n "${extracted}" ]] || fail "Unable to resolve Railway domain for ${service}"
  if [[ "${extracted}" =~ ^https?:// ]]; then
    printf '%s\n' "${extracted}"
  else
    printf 'https://%s\n' "${extracted}"
  fi
}

ensure_receipt_volume() {
  log "railway" "Ensuring persistent volume for receipt"
  local list_json volume_name
  list_json="$(railway volume --service receipt --environment "${RAILWAY_ENVIRONMENT_NAME}" list --json)"
  volume_name="$(read_json_value "${list_json}" "volume_mount:/app/.receipt/data" || true)"

  if [[ -n "${volume_name}" ]]; then
    log "railway" "Reusing receipt volume ${volume_name}"
    return
  fi

  railway volume --service receipt --environment "${RAILWAY_ENVIRONMENT_NAME}" add --mount-path /app/.receipt/data --json >/dev/null
}

set_service_var() {
  local service="$1"
  local kv="$2"
  railway variable set --service "${service}" --environment "${RAILWAY_ENVIRONMENT_NAME}" --skip-deploys "${kv}" >/dev/null
}

sync_common_service_vars() {
  local service="$1"
  local dockerfile_path="$2"
  shift 2

  set_service_var "${service}" "RAILWAY_DOCKERFILE_PATH=${dockerfile_path}"
  while (($#)); do
    set_service_var "${service}" "$1"
    shift
  done
}

sync_service_variables() {
  log "railway" "Syncing service variables"

  sync_common_service_vars \
    "receipt-web" \
    "deploy/Dockerfile.receipt-web" \
    "VITE_APP_INSTANCE_MODE=self_hosted" \
    "VITE_SELF_HOST_SOURCE=railway" \
    "VITE_ENABLE_EMBEDDING=false" \
    "VITE_DISABLE_REDIS=false" \
    "VITE_ENABLE_ORGANIZATION_PROVIDER_KEYS=true" \
    "ALLOW_USER_COST_DISPLAY=true" \
    "BETTER_AUTH_URL=${RECEIPT_WEB_PUBLIC_URL}" \
    "VITE_BETTER_AUTH_URL=${RECEIPT_WEB_PUBLIC_URL}" \
    "BETTER_AUTH_SECRET=${BETTER_AUTH_SECRET}" \
    "SELF_HOSTED_SETUP_TOKEN=${SELF_HOSTED_SETUP_TOKEN}" \
    "RECEIPT_REPO_KEY=${RECEIPT_REPO_KEY}" \
    "VITE_ZERO_CACHE_URL=${RECEIPT_ZERO_CACHE_PUBLIC_URL}" \
    "ZERO_QUERY_URL=${RECEIPT_WEB_PUBLIC_URL}/api/zero/query" \
    "ZERO_MUTATE_URL=${RECEIPT_WEB_PUBLIC_URL}/api/zero/mutate" \
    "ZERO_QUERY_FORWARD_COOKIES=true" \
    "ZERO_MUTATE_FORWARD_COOKIES=true" \
    "ZERO_UPSTREAM_DB=\${{postgres.DATABASE_URL}}" \
    "REDIS_URL=\${{redis.REDIS_URL}}" \
    "UPLOAD_STORAGE_PROVIDER=${UPLOAD_STORAGE_PROVIDER}" \
    "CF_MARKDOWN_WORKER_URL=${CF_MARKDOWN_WORKER_URL}" \
    "CF_MARKDOWN_WORKER_TOKEN=${CF_MARKDOWN_WORKER_TOKEN}"

  if [[ "${UPLOAD_STORAGE_PROVIDER}" == "s3_compatible" ]]; then
    sync_common_service_vars \
      "receipt-web" \
      "deploy/Dockerfile.receipt-web" \
      "S3_ENDPOINT=${S3_ENDPOINT}" \
      "S3_ACCESS_KEY_ID=${S3_ACCESS_KEY_ID}" \
      "S3_SECRET_ACCESS_KEY=${S3_SECRET_ACCESS_KEY}" \
      "S3_BUCKET_NAME=${S3_BUCKET_NAME}" \
      "S3_REGION=${S3_REGION:-auto}"
    if [[ -n "${S3_PUBLIC_BASE_URL:-}" ]]; then
      set_service_var "receipt-web" "S3_PUBLIC_BASE_URL=${S3_PUBLIC_BASE_URL}"
    fi
  else
    sync_common_service_vars \
      "receipt-web" \
      "deploy/Dockerfile.receipt-web" \
      "R2_ACCOUNT_ID=${R2_ACCOUNT_ID}" \
      "R2_ACCESS_KEY_ID=${R2_ACCESS_KEY_ID}" \
      "R2_SECRET_ACCESS_KEY=${R2_SECRET_ACCESS_KEY}" \
      "R2_BUCKET_NAME=${R2_BUCKET_NAME}" \
      "R2_PUBLIC_BASE_URL=${R2_PUBLIC_BASE_URL}"
  fi

  if [[ -n "${AI_GATEWAY_API_KEY:-}" ]]; then
    set_service_var "receipt-web" "AI_GATEWAY_API_KEY=${AI_GATEWAY_API_KEY}"
  fi
  if [[ -n "${OPENAI_API_KEY:-}" ]]; then
    set_service_var "receipt-web" "OPENAI_API_KEY=${OPENAI_API_KEY}"
  fi
  if [[ -n "${ANTHROPIC_API_KEY:-}" ]]; then
    set_service_var "receipt-web" "ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY}"
  fi
  if [[ -n "${CHAT_TITLE_GENERATION_MODEL:-}" ]]; then
    set_service_var "receipt-web" "CHAT_TITLE_GENERATION_MODEL=${CHAT_TITLE_GENERATION_MODEL}"
  fi

  sync_common_service_vars \
    "receipt-zero-cache" \
    "deploy/Dockerfile.receipt-zero-cache" \
    "ZERO_UPSTREAM_DB=\${{postgres.DATABASE_URL}}" \
    "ZERO_QUERY_URL=${RECEIPT_WEB_PUBLIC_URL}/api/zero/query" \
    "ZERO_MUTATE_URL=${RECEIPT_WEB_PUBLIC_URL}/api/zero/mutate" \
    "ZERO_QUERY_FORWARD_COOKIES=true" \
    "ZERO_MUTATE_FORWARD_COOKIES=true" \
    "ZERO_APP_ID=${ZERO_APP_ID:-receipt}" \
    "ZERO_LOG_LEVEL=${ZERO_LOG_LEVEL:-info}"

  sync_common_service_vars \
    "receipt" \
    "deploy/Dockerfile.receipt" \
    "PORT=8787" \
    "JOB_BACKEND=local" \
    "DATA_DIR=/app/.receipt/data" \
    "RECEIPT_DATA_DIR=/app/.receipt/data" \
    "RECEIPT_WORKDIR=/app" \
    "RECEIPT_CODEX_BIN=${RECEIPT_CODEX_BIN:-codex}" \
    "RECEIPT_REPO_KEY=${RECEIPT_REPO_KEY}"

  if [[ -n "${OPENAI_API_KEY:-}" ]]; then
    set_service_var "receipt" "OPENAI_API_KEY=${OPENAI_API_KEY}"
  fi
  if [[ -n "${ANTHROPIC_API_KEY:-}" ]]; then
    set_service_var "receipt" "ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY}"
  fi
}

deploy_markdown_worker() {
  log "cloudflare" "Deploying markdown worker"
  local deploy_output

  printf '%s' "${CF_MARKDOWN_WORKER_TOKEN}" \
    | (cd "${ROOT_DIR}/workers/markdown-converter" && "${WRANGLER_BIN[@]}" secret put INTERNAL_TOKEN --name receipt-markdown-converter >/dev/null)

  deploy_output="$(
    cd "${ROOT_DIR}/workers/markdown-converter" \
      && "${WRANGLER_BIN[@]}" deploy --keep-vars --name receipt-markdown-converter
  )"

  CF_MARKDOWN_WORKER_URL="${CF_MARKDOWN_WORKER_URL:-$(printf '%s\n' "${deploy_output}" | grep -Eo 'https://[^ ]+workers.dev' | head -n1 || true)}"
  [[ -n "${CF_MARKDOWN_WORKER_URL}" ]] || fail "Unable to determine Cloudflare worker URL from wrangler deploy output"
  export CF_MARKDOWN_WORKER_URL
}

run_zero_migrations() {
  log "database" "Running production-safe Postgres migrations"
  (
    cd "${ROOT_DIR}"
    "${RAILWAY_BIN[@]}" run \
      --service receipt-web \
      --environment "${RAILWAY_ENVIRONMENT_NAME}" \
      --project "${RAILWAY_PROJECT_ID}" \
      bun run --cwd apps/start zero:migrate
  )
}

deploy_service() {
  local service="$1"
  log "deploy" "Deploying ${service}"
  (cd "${ROOT_DIR}" && "${RAILWAY_BIN[@]}" up . --service "${service}" --environment "${RAILWAY_ENVIRONMENT_NAME}" --project "${RAILWAY_PROJECT_ID}" --ci --detach)
}

smoke_get_json_ok() {
  local url="$1"
  curl -fsSL --max-time 30 "${url}" >/dev/null
}

resolve_smoke_model() {
  if [[ -n "${DEPLOY_SMOKE_MODEL:-}" ]]; then
    printf '%s\n' "${DEPLOY_SMOKE_MODEL}"
    return
  fi

  if [[ -n "${AI_GATEWAY_API_KEY:-}" ]]; then
    printf 'openai/gpt-5-mini\n'
    return
  fi

  fail "Unable to determine DEPLOY_SMOKE_MODEL automatically without AI_GATEWAY_API_KEY. Set DEPLOY_SMOKE_MODEL explicitly when validating a non-gateway chat path."
}

run_authenticated_chat_smoke() {
  [[ -n "${DEPLOY_SMOKE_EMAIL:-}" && -n "${DEPLOY_SMOKE_PASSWORD:-}" ]] || return 0

  log "smoke" "Running authenticated chat smoke"

  local cookie_jar auth_response headers_file chat_response smoke_model
  cookie_jar="$(mktemp)"
  headers_file="$(mktemp)"
  smoke_model="$(resolve_smoke_model)"

  auth_response="$(
    curl -fsSL -c "${cookie_jar}" -D "${headers_file}" \
      -H 'Content-Type: application/json' \
      -H 'x-receipt-setup-token: '"${SELF_HOSTED_SETUP_TOKEN}" \
      -X POST \
      "${RECEIPT_WEB_PUBLIC_URL}/api/auth/sign-in/email" \
      -d "{\"email\":\"${DEPLOY_SMOKE_EMAIL}\",\"password\":\"${DEPLOY_SMOKE_PASSWORD}\"}"
  )"

  [[ -n "${auth_response}" ]] || fail "Authentication smoke returned an empty response"

  chat_response="$(
    curl -sS -o /dev/null -w '%{http_code}' -b "${cookie_jar}" \
      -H 'Content-Type: application/json' \
      -X POST \
      "${RECEIPT_WEB_PUBLIC_URL}/api/chat" \
      -d "{\"message\":\"deployment smoke test\",\"threadId\":null,\"model\":\"${smoke_model}\"}"
  )"

  rm -f "${cookie_jar}" "${headers_file}"
  [[ "${chat_response}" == "200" ]] || fail "Authenticated /api/chat smoke failed with status ${chat_response}"
}

post_deploy_smoke() {
  log "smoke" "Running public health checks"
  smoke_get_json_ok "${RECEIPT_WEB_PUBLIC_URL}/health"
  smoke_get_json_ok "${RECEIPT_ZERO_CACHE_PUBLIC_URL}/"
  smoke_get_json_ok "${RECEIPT_PUBLIC_URL}/healthz"
  smoke_get_json_ok "${RECEIPT_PUBLIC_URL}/receipt"
  smoke_get_json_ok "${RECEIPT_PUBLIC_URL}/factory"
  run_authenticated_chat_smoke
}

bootstrap_railway() {
  railway_link_context

  ensure_service "receipt-web"
  ensure_service "receipt-zero-cache"
  ensure_service "receipt"
  ensure_service "postgres" "postgres"
  ensure_service "redis" "redis"
  ensure_receipt_volume

  RECEIPT_WEB_PUBLIC_URL="$(ensure_generated_domain "receipt-web" "${RECEIPT_WEB_PUBLIC_URL:-}")"
  RECEIPT_ZERO_CACHE_PUBLIC_URL="$(ensure_generated_domain "receipt-zero-cache" "${RECEIPT_ZERO_CACHE_PUBLIC_URL:-}")"
  RECEIPT_PUBLIC_URL="$(ensure_generated_domain "receipt" "${RECEIPT_PUBLIC_URL:-}")"
  export RECEIPT_WEB_PUBLIC_URL RECEIPT_ZERO_CACHE_PUBLIC_URL RECEIPT_PUBLIC_URL

  sync_service_variables
}

print_summary() {
  log "done" "Deployment complete"
  printf 'receipt-web: %s\n' "${RECEIPT_WEB_PUBLIC_URL}"
  printf 'receipt-zero-cache: %s\n' "${RECEIPT_ZERO_CACHE_PUBLIC_URL}"
  printf 'receipt: %s\n' "${RECEIPT_PUBLIC_URL}"
  printf 'markdown-worker: %s\n' "${CF_MARKDOWN_WORKER_URL}"
}

main() {
  load_deploy_env
  ensure_runtime_defaults
  preflight
  build_validation
  bootstrap_railway
  deploy_markdown_worker
  sync_service_variables
  run_zero_migrations
  deploy_service "receipt-zero-cache"
  deploy_service "receipt"
  deploy_service "receipt-web"
  post_deploy_smoke
  print_summary
}

main "$@"
