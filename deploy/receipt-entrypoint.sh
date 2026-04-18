#!/usr/bin/env bash
set -euo pipefail

mkdir -p "${DATA_DIR:-/app/.receipt/data}" "${HOME:-/app/.receipt/home}"

exec bun run receipt:start
