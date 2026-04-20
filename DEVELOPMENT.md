# Development Guide

This guide covers how to set up and run the Receipt development environment locally.

Production and staging self-hosting use the Railway deployment flow documented in [README.md](./README.md#self-hosting) via `bun run deploy:all`.
For local full-stack startup, use `bun run start:all` from the repo root.

## Prerequisites

- [Bun](https://bun.sh/) (v1.2.23 or later) - Runtime and package manager
- [Docker](https://docs.docker.com/get-docker/) - For PostgreSQL

## Quick Start

For the impatient, here is the minimal setup to get the dev server running:

```bash
# 1. Install dependencies
bun install

# 2. Start PostgreSQL
docker compose -f docker-compose.postgres.yml up -d

# 3. Copy environment template
cp apps/start/.env.example apps/start/.env.local
# Edit .env.local: BETTER_AUTH_SECRET, and ZERO_UPSTREAM_DB=postgresql://receipt:receipt@localhost:5432/receipt

# 4. Compile Paraglide (required before db:reset / Better Auth migrations)
bun run --cwd apps/start i18n:compile

# 5. Set up database schema
bun run web:db:reset

# 6. Start the dev server
bun run dev
```

The app will be available at `http://localhost:3000`.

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

Edit `apps/start/.env.local` and configure the required envs (including `ZERO_UPSTREAM_DB` for Postgres).

Next, initialize the database schema:

```bash
bun run --cwd apps/start i18n:compile
bun run web:db:reset
```

(`web:db:reset` runs `apps/start`’s `db:reset` from the repo root.)

### 3. Environment Configuration

See `apps/start/.env.example` for all variables. For local Docker Postgres, use `ZERO_UPSTREAM_DB=postgresql://receipt:receipt@localhost:5432/receipt` as in `docker-compose.postgres.yml`.

### 4. Markdown Converter Worker Setup

Receipt uses a Cloudflare Worker to convert uploaded files (PDFs, Office docs, etc.) to markdown. This is required for file attachments.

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
cd node_modules/@rocicorp/zero-sqlite3
npm run install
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
cd node_modules/@rocicorp/zero-sqlite3
npm run install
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
