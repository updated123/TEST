# Repository Guidelines

## Project Structure & Module Organization

This repo is a Bun + Turborepo monorepo.

- `apps/start`: TanStack Start app (Vite), main app source in `apps/start/src`, static files in `apps/start/public`.
- `packages/ui`, `packages/utils`, `packages/chat-scroll`, `packages/tailwind-config`: shared workspace packages.
- `reference/`: upstream/reference snapshots; do not treat as active app code.

Prefer changes in `apps/*/src` and `packages/*/src`. Keep shared logic in `packages/*` and app-specific logic in each app.

## Build, Test, and Development Commands

Run from repo root unless noted.

- `bun install`: install workspace dependencies before running any local app, runtime, or test command.
- `bun run lint`: run workspace lint tasks.
- `bun run check`: run workspace checks.
- `cd apps/start && bun run test`: run Vitest tests for the TanStack app.

## Agent Dev Setup

When an agent needs to bootstrap a fresh local dev environment, use this order from the repo root so setup stays consistent with the checked-in scripts:

1. Run `bun install`.
2. Copy `apps/start/.env.example` to `apps/start/.env.local`.
3. Set at least `BETTER_AUTH_SECRET`, `ZERO_UPSTREAM_DB=postgresql://receipt:receipt@localhost:5432/receipt`, and `OPENAI_API_KEY` in `apps/start/.env.local`.
4. If you are not working on embeddings, set `VITE_ENABLE_EMBEDDING=false` to avoid an unnecessary local Qdrant requirement.
5. Start Postgres with `docker compose -f docker-compose.postgres.yml up -d`.
6. Install the Zero native binding by running `npm run install` inside `node_modules/@rocicorp/zero-sqlite3`, or inside `node_modules/.bun/@rocicorp+zero-sqlite3@<version>/node_modules/@rocicorp/zero-sqlite3` when Bun hoists it there.
7. Run `bun run --cwd apps/start i18n:compile`.
8. Run `bun run web:db:reset`.
9. Start the stack with `bun run dev` for day-to-day development, or `bun run start:all` for the supervised production-like stack.
10. Verify readiness with `bun run validate:stack` if the stack is already up, or `VALIDATE_STACK_START=1 bun run validate:stack` to let the validator boot the stack first.

`bun run validate:stack` checks the web app, Zero cache, Receipt runtime, `receipt doctor`, and the Codex probe. It requires `OPENAI_API_KEY` because `receipt doctor` enforces provider readiness.

If the task needs Factory `computer` execution through Lima on macOS, bootstrap the VM from the repo root with `bun run setup:lima`. The script installs Lima with Homebrew when `limactl` is missing, creates or updates the `receipt-factory-v2` template, provisions the guest with `git`, `gh`, `node`, `bun`, `codex`, `docker`, `chromium`, and `aws`, then stops the template after verification.

After `bun run setup:lima`, use `limactl start receipt-factory-v2` and `limactl shell receipt-factory-v2` when you need to inspect the guest manually. The Factory computer lane can then run with `bun src/cli.ts factory run --execution-path computer --prompt "..."` from `packages/receipt-app`, or through the operator/computer workflow in the Receipt runtime. Customize the template with `RECEIPT_LIMA_TEMPLATE_NAME`, `RECEIPT_LIMA_TEMPLATE_VERSION`, `RECEIPT_LIMA_TEMPLATE_DISK_GB`, `RECEIPT_LIMA_TEMPLATE_MEMORY_GB`, `RECEIPT_LIMA_TEMPLATE_CPUS`, or `RECEIPT_LIMACTL_BIN` when the default VM is not suitable.

## Naming Conventions

- Naming: components `Kebab-Case.tsx`, hooks `use-*.ts(x)` or `use*.ts(x)`, route files follow framework conventions.

## Testing Guidelines

- Framework: Vitest is configured in `apps/start` (`bun run test` there).
- Current state: there are few/no committed app tests yet.
- Add tests as `*.test.ts` / `*.test.tsx`, colocated with code in `apps/start/src` (or package `src` for shared logic).

## Comments in code

- You need to add comprehensive documentation for the code you write, so future devs and underestend the code with ease
- DO NOT abuse comments and a way to "respond" to user question or request, they need to be real informatives
- DO NOT spam comments for irelevant code 
- For complex logic or parts of a service, you can explain the implementation so future devs know why that code is the way it is

### Non-obvious caveats

- **`@rocicorp/zero-sqlite3` native binary**: After `bun install`, the `zero-cache-dev` process needs the native `better_sqlite3.node` binary. Run `npm run install` from the package directory to download the prebuilt binary via `prebuild-install`. With Bun, the package may live under `node_modules/.bun/@rocicorp+zero-sqlite3@<version>/node_modules/@rocicorp/zero-sqlite3` — use that path if `node_modules/@rocicorp/zero-sqlite3` does not exist. Without this step, `zero-cache` will crash with "Could not locate the bindings file."

## Receipt Factory Worker Context

Use the checked-in skill at `skills/factory-receipt-worker/SKILL.md` when working inside a Factory task worktree, reviewing Factory candidate or integration failures, or debugging what context a Factory Codex run can see.

### Bootstrap Order

1. Read the current task context summary under `.receipt/factory/<taskId>.context.md`.
2. Read the current context pack under `.receipt/factory/<taskId>.context-pack.json`.
3. Read the generated Receipt CLI surface under `.receipt/factory/<taskId>.receipt-cli.md`, and use the current task manifest under `.receipt/factory/<taskId>.manifest.json` only when you need exact contract, path, or ref reconciliation.
4. Run the generated memory script from `.receipt/factory/<taskId>.memory.cjs` for `context`, `objective`, and the relevant scope summaries before assuming the prompt told you everything.
5. If you need a controller-side reconstruction of what happened before retrying, reviewing, or course-correcting, use `receipt factory investigate <objectiveId|taskId|candidateId|jobId|runId>` from the repo root.
6. If you need repo-level self-improvement signals or cross-objective run quality, use `receipt factory audit [--limit <n>]` from the repo root.
7. If a live Factory task is drifting, use `receipt factory steer <jobId> --message ...` or `receipt factory follow-up <jobId> --message ...` from the repo root instead of assuming the worker will recover on its own.
8. If you need a reproducible evidence bundle for how long-running live intervention behaves, use `receipt factory experiment long-run`.
9. Do not call `receipt factory inspect` from inside a task worktree by default. The packet already mounts recent receipts and objective state, and worktree-side inspect can fail on receipt lock files outside the writable workspace.
10. Use `receipt inspect`, `receipt trace`, `receipt replay`, and `receipt memory ...` only as needed for deeper evidence, and prefer controller-side inspection over task-worktree inspection when live objective state is required.

### Working Rules

- Treat the prompt as bootstrap only, not as the full source of truth.
- Treat the task context summary as the fast bootstrap digest; reopen the manifest or raw context pack only when you need exact fields, paths, refs, or contradiction checks.
- Prefer current worktree packet first, current objective receipts second, repo-shared memory third.
- Use the generated Receipt CLI surface before ad hoc broader `receipt ...` exploration.
- Query the packet and mounted recent receipts before making retry, review, or inherited-failure claims.
- When you need to explain or repair a failed attempt from controller-side evidence, run `receipt factory investigate ...` before deciding the next retry or operator handoff.
- When you need to judge whether the system is improving, whether a run took the easy route, or whether shared memory should be promoted, run `receipt factory audit ...` and prefer the dedicated audit memory scopes over repo-shared guesses.
- When checks fail, inspect prior candidate and check history in the current objective before deciding the failure is inherited.
- Write concise durable notes only after gathering evidence from the packet, receipts, or memory.
- Do not assume generated repo-profile skills outside the worktree are required; the committed repo skill and the current packet are the default worker interface.

### Shared Context

The following are shared with the Factory worker and can be queried directly:

- committed repo files
- this repo `AGENTS.md`
- checked-in repo skills under `skills/`
- current worktree files
- current task packet under `.receipt/factory/`
- current task context summary and generated Receipt CLI surface under `.receipt/factory/`
- `receipt` CLI on `PATH`
- `DATA_DIR`-backed receipts and memory reachable through `receipt`
- current-objective receipt history and memory scopes
- candidate and check history reachable through existing Factory and receipt commands

### Not Automatically Shared

Do not assume direct access to:

- arbitrary cross-objective receipt discovery
- other task worktrees' raw filesystem state
- uncommitted source changes outside the current worktree
- controller state that has not been written into receipts or memory
