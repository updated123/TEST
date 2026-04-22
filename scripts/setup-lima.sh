#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIMACTL_BIN="${RECEIPT_LIMACTL_BIN:-limactl}"
TEMPLATE_VERSION="${RECEIPT_LIMA_TEMPLATE_VERSION:-receipt-factory-v2}"
TEMPLATE_NAME="${RECEIPT_LIMA_TEMPLATE_NAME:-$TEMPLATE_VERSION}"
TEMPLATE_DISK_GB="${RECEIPT_LIMA_TEMPLATE_DISK_GB:-30}"
TEMPLATE_MEMORY_GB="${RECEIPT_LIMA_TEMPLATE_MEMORY_GB:-8}"
TEMPLATE_CPUS="${RECEIPT_LIMA_TEMPLATE_CPUS:-4}"
GUEST_SETUP_SCRIPT="$ROOT_DIR/scripts/factory-lima-guest-setup.sh"

need_cmd() {
  if command -v "$1" >/dev/null 2>&1; then
    return 0
  fi
  echo "missing required command: $1" >&2
  exit 1
}

print_step() {
  printf '\n[%s] %s\n' "$(date '+%H:%M:%S')" "$1"
}

ensure_limactl() {
  if command -v "$LIMACTL_BIN" >/dev/null 2>&1; then
    return 0
  fi
  if command -v brew >/dev/null 2>&1; then
    print_step "Installing Lima with Homebrew"
    brew install lima
  fi
  command -v "$LIMACTL_BIN" >/dev/null 2>&1 || {
    echo "limactl is required. Install Lima first or set RECEIPT_LIMACTL_BIN." >&2
    exit 1
  }
}

instance_exists() {
  "$LIMACTL_BIN" list --json 2>/dev/null | grep -q "\"name\":\"$1\""
}

create_template_if_needed() {
  if instance_exists "$TEMPLATE_NAME"; then
    return 0
  fi
  print_step "Creating Lima template $TEMPLATE_NAME"
  "$LIMACTL_BIN" create \
    "--name=$TEMPLATE_NAME" \
    "template:debian-13" \
    --set ".mounts=[]" \
    "--disk=$TEMPLATE_DISK_GB" \
    "--memory=$TEMPLATE_MEMORY_GB" \
    "--cpus=$TEMPLATE_CPUS" \
    --tty=false
}

start_template() {
  print_step "Starting Lima template $TEMPLATE_NAME"
  "$LIMACTL_BIN" start "$TEMPLATE_NAME"
}

read_template_version() {
  "$LIMACTL_BIN" shell "$TEMPLATE_NAME" sh -lc "cat ~/.receipt/factory-template-version 2>/dev/null || true" \
    | tr -d '\r' | tail -n 1
}

run_guest_setup() {
  print_step "Bootstrapping guest tools inside $TEMPLATE_NAME"
  RECEIPT_LIMA_TEMPLATE_VERSION="$TEMPLATE_VERSION" \
    "$LIMACTL_BIN" shell "$TEMPLATE_NAME" env RECEIPT_LIMA_TEMPLATE_VERSION="$TEMPLATE_VERSION" bash -l < "$GUEST_SETUP_SCRIPT"
}

verify_template() {
  print_step "Verifying Lima template tooling"
  "$LIMACTL_BIN" shell "$TEMPLATE_NAME" bash -lc '
set -euo pipefail
export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"
command -v git >/dev/null
command -v gh >/dev/null
command -v node >/dev/null
command -v bun >/dev/null
command -v codex >/dev/null
command -v docker >/dev/null
command -v chromium >/dev/null
command -v aws >/dev/null
aws --version
cat "$HOME/.receipt/factory-template-version"
'
}

stop_template() {
  print_step "Stopping Lima template $TEMPLATE_NAME"
  "$LIMACTL_BIN" stop "$TEMPLATE_NAME" >/dev/null 2>&1 || true
}

main() {
  need_cmd bash
  need_cmd grep
  need_cmd tr
  ensure_limactl
  [[ -f "$GUEST_SETUP_SCRIPT" ]] || {
    echo "guest setup script not found: $GUEST_SETUP_SCRIPT" >&2
    exit 1
  }
  create_template_if_needed
  start_template
  current_version="$(read_template_version || true)"
  if [[ "$current_version" != "$TEMPLATE_VERSION" ]]; then
    run_guest_setup
  else
    print_step "Lima template $TEMPLATE_NAME already at $TEMPLATE_VERSION"
  fi
  verify_template
  stop_template
  print_step "Receipt Lima template is ready"
  cat <<EOF
Template name: $TEMPLATE_NAME
Template version: $TEMPLATE_VERSION
limactl bin: $(command -v "$LIMACTL_BIN")

Next:
  bun src/cli.ts factory run --execution-path computer --prompt "..."
EOF
}

main "$@"
