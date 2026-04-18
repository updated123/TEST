#!/usr/bin/env bash
set -euo pipefail

export ZERO_PORT="${PORT:-4848}"
export ZERO_REPLICA_FILE="${ZERO_REPLICA_FILE:-/tmp/zero.db}"
export ZERO_LOG_FORMAT="${ZERO_LOG_FORMAT:-json}"
export ZERO_QUERY_FORWARD_COOKIES="${ZERO_QUERY_FORWARD_COOKIES:-true}"
export ZERO_MUTATE_FORWARD_COOKIES="${ZERO_MUTATE_FORWARD_COOKIES:-true}"

exec bunx zero-cache
