#!/usr/bin/env bash
set -euo pipefail

# Receipt smoke tests mutate shared runtime state, build artifacts, and git
# worktrees. Running files concurrently makes the suite non-deterministic even
# when the underlying product code is correct, so keep the smoke contract
# explicitly serialized for CI and handoff validation.
bun run build
bun test ./tests/smoke --max-concurrency=1
