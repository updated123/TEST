# Development Guide

This guide covers how to set up and run the Receipt development environment locally.

Production and staging self-hosting use the Railway deployment flow documented in [README.md](./README.md#self-hosting) via `bun run deploy:all`.
For local full-stack startup, use `bun run start:all` from the repo root.

## Prerequisites

- [Bun](https://bun.sh/) (v1.2.23 or later) - Runtime and package manager
- [Docker](https://docs.docker.com/get-docker/) - For PostgreSQL

## Lima VM Setup

Receipt's Factory `computer` execution path uses Lima on macOS. In this repo, that lane is the Computer Use Receipt workflow. If you want to run Factory work inside the managed VM instead of only on the host, bootstrap the template from the repo root with:

```bash
bun run setup:lima
```

What this does:

- installs Lima with Homebrew when `limactl` is not already available
- creates or reuses the `receipt-factory-v2` template
- provisions the guest with `git`, `gh`, `node`, `bun`, `codex`, `docker`, `chromium`, and `aws`
- verifies the guest toolchain, then stops the template

If you do not use Homebrew, install Lima manually first so `limactl` is on `PATH`, then rerun `bun run setup:lima`.

Useful overrides:

```bash
RECEIPT_LIMA_TEMPLATE_NAME=receipt-factory-dev
RECEIPT_LIMA_TEMPLATE_VERSION=receipt-factory-v2
RECEIPT_LIMA_TEMPLATE_DISK_GB=40
RECEIPT_LIMA_TEMPLATE_MEMORY_GB=12
RECEIPT_LIMA_TEMPLATE_CPUS=6
RECEIPT_LIMACTL_BIN=/absolute/path/to/limactl
```

Manual guest access after bootstrap:

```bash
limactl start receipt-factory-v2
limactl shell receipt-factory-v2
```

To run Receipt Factory against the Lima-backed computer lane from the app runtime or CLI, use the `computer` execution path. For a direct CLI example:

```bash
cd packages/receipt-app
bun src/cli.ts factory run --execution-path computer --prompt "..."
```

## Quick Start

For the impatient, here is the minimal setup to get the dev server running:

```bash
# 1. Install dependencies
bun install

# 2. Copy environment template
cp apps/start/.env.example apps/start/.env.local

# 3. Edit apps/start/.env.local with the minimum local values:
#    BETTER_AUTH_SECRET=local-dev-secret
#    ZERO_UPSTREAM_DB=postgresql://receipt:receipt@localhost:5432/receipt
#    OPENAI_API_KEY=...
#    VITE_ENABLE_EMBEDDING=false   # unless you are testing Qdrant-backed flows

# 4. Start PostgreSQL
docker compose -f docker-compose.postgres.yml up -d

# 5. Install the Zero native binding
if [ -d node_modules/@rocicorp/zero-sqlite3 ]; then
  (cd node_modules/@rocicorp/zero-sqlite3 && npm run install)
else
  (cd node_modules/.bun/@rocicorp+zero-sqlite3@*/node_modules/@rocicorp/zero-sqlite3 && npm run install)
fi

# 6. Compile Paraglide (required before db:reset / Better Auth migrations)
bun run --cwd apps/start i18n:compile

# 7. Set up database schema
bun run web:db:reset

# 8. Start the dev server
bun run dev

# 9. Verify the stack once it is up
bun run validate:stack
```

The app will be available at `http://localhost:3000`.
If you want the validator to boot the stack for you, use `VALIDATE_STACK_START=1 bun run validate:stack` instead.

## Detailed Setup

### 1. Install Dependencies

```bash
bun install
```

This installs all workspace dependencies across the monorepo.

### 2. Database Setup

Receipt uses PostgreSQL for persistence. The easiest way is via Docker:

```bash
docker compose -f docker-compose.postgres.yml up -d
```

This starts PostgreSQL on port 5432 with:

- Database: `receipt`
- Username: `receipt`
- Password: `receipt`

Create your local environment file (if you have not already):

```bash
cp apps/start/.env.example apps/start/.env.local
```

Edit `apps/start/.env.local` and configure the required envs. For a minimal agent-friendly local setup, set:

```bash
BETTER_AUTH_SECRET=local-dev-secret
ZERO_UPSTREAM_DB=postgresql://receipt:receipt@localhost:5432/receipt
OPENAI_API_KEY=your-provider-key
VITE_ENABLE_EMBEDDING=false
```

`OPENAI_API_KEY` is required by `bun run validate:stack` because the validator runs `receipt doctor`. Leave `VITE_ENABLE_EMBEDDING=true` only when you are also configuring Qdrant for attachment retrieval/indexing work.

Next, initialize the database schema:

```bash
bun run --cwd apps/start i18n:compile
bun run web:db:reset
```

(`web:db:reset` runs `apps/start`’s `db:reset` from the repo root.)

### 3. Environment Configuration

See `apps/start/.env.example` for all variables. For local Docker Postgres, use `ZERO_UPSTREAM_DB=postgresql://receipt:receipt@localhost:5432/receipt` as in `docker-compose.postgres.yml`.

### 4. Markdown Converter Worker Setup

Receipt uses a Cloudflare Worker to convert uploaded files (PDFs, Office docs, etc.) to markdown. This is only required when you need file attachment conversion locally.

```bash
bun setup:markdown-worker
```

This interactive script will:

1. Check prerequisites
2. Authenticate with Cloudflare
3. Deploy the worker
4. Generate API credentials

Add the output to your `apps/start/.env.local`:

```bash
CF_MARKDOWN_WORKER_URL=https://your-worker.your-subdomain.workers.dev
CF_MARKDOWN_WORKER_TOKEN=your-generated-token
```

### 5. Zero Cache Binary

After installation, Zero's native SQLite binary needs to be downloaded:

```bash
if [ -d node_modules/@rocicorp/zero-sqlite3 ]; then
  (cd node_modules/@rocicorp/zero-sqlite3 && npm run install)
else
  (cd node_modules/.bun/@rocicorp+zero-sqlite3@*/node_modules/@rocicorp/zero-sqlite3 && npm run install)
fi
```

Without this, the Zero cache will crash with "Could not locate the bindings file."

## Running the Dev Server

From the repository root:

```bash
bun run dev
```

This starts:

- The TanStack Start dev server on port 3000
- Zero cache on port 4848
- Turbo task runner with TUI

Access the app at: `http://localhost:3000`

In **cloud** mode (default), **sign-up email OTP is skipped** while you use `bun run dev`, so you do not need Resend for a new account. To exercise the OTP UI locally, set `VITE_REQUIRE_SIGNUP_EMAIL_OTP=1` in `apps/start/.env.local` and restart the dev server. For `bun run start:all`, the web app is a production build: the supervisor now exports `VITE_DISABLE_EMAIL_VERIFICATION_OTP=1` by default unless you opt back in with `START_ALL_USE_SIGNUP_EMAIL_OTP=1`.

For a production-like supervised local stack, run `bun run start:all` after `bun run web:db:reset`. That script can also load extra env files through `START_ALL_ENV_FILE=/absolute/path/to/.env` or `START_ALL_ENV_FILES=file1,file2`.

Factory computer execution is separate from the normal host-local web stack. Use `bun run setup:lima` once to prepare the Lima template before relying on the `computer` execution path.

## Stack Validation

Once the stack is running, verify the full local setup with:

```bash
bun run validate:stack
```

If you want the validator to start the stack in the background first:

```bash
VALIDATE_STACK_START=1 bun run validate:stack
```

The validator checks the web app, Zero cache, Receipt runtime, `receipt doctor`, and a Codex file-read probe. Set `VALIDATE_STACK_FACTORY_RUN=1` when you also want a non-mutating factory run plus an investigation artifact bundle.

### Available Scripts

From repository root:

```bash
bun run dev          # Start dev server with Zero cache
bun run build        # Build for production
bun run lint         # Run linter across all packages
bun run web:db:reset # Reset database and run migrations (from repo root)
```

From `apps/start/`:

```bash
# Database
bun run db:reset     # Reset database and run migrations
bun run zero:migrate # Run Zero migrations
bun run zero:reset   # Reset Zero sync state

# Development
bun run dev          # Start dev server only
bun run zero-cache   # Start Zero cache only

# Testing
bun run test         # Run Vitest tests
bun run lint         # Run ESLint
bun run lint:fix     # Run ESLint with auto-fix

# Utilities
bun run seed:dummy-chats  # Seed with test data
```

## Troubleshooting

### "Could not locate the bindings file" (Zero)

The SQLite native binary needs to be installed:

```bash
if [ -d node_modules/@rocicorp/zero-sqlite3 ]; then
  (cd node_modules/@rocicorp/zero-sqlite3 && npm run install)
else
  (cd node_modules/.bun/@rocicorp+zero-sqlite3@*/node_modules/@rocicorp/zero-sqlite3 && npm run install)
fi
```

### Port already in use

- Port 3000: Used by the TanStack Start dev server
- Port 4848: Used by Zero cache
- Port 5432: Used by PostgreSQL

If these are taken, you can modify ports in the respective config files.

### Database connection errors

Ensure PostgreSQL is running:

```bash
docker compose -f docker-compose.postgres.yml ps
```

If needed, restart it:

```bash
docker compose -f docker-compose.postgres.yml restart
```

See [README.md](./README.md) for more project details.
