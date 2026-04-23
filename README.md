<h1 align="center">Receipt</h1>
<p align="center">High-performance AI chat infrastructure built for teams.</p>

<p align="center">
  <a href="#self-hosting"><strong>Deploy on Railway</strong></a> ·
  <a href="#self-hosting"><strong>Self-hosting</strong></a> ·
  <a href="./DEVELOPMENT.md"><strong>Local Development</strong></a> ·
  <a href="./architecture.md"><strong>Architecture</strong></a> ·
  <a href="./docs/README.md"><strong>Runtime Docs</strong></a>
</p>

## Introduction

Receipt is a Bun + TanStack platform designed to make AI chat feel instant.

The core product goal is simple: maximize responsiveness and quality-of-life while preserving native provider behavior and enterprise-grade workspace controls.

Receipt is built around TanStack Start, Rocicorp Zero for sync-first state and realtime updates, and the AI SDK for multi-provider support.

The integrated repo also includes the upstream Receipt runtime documentation under [`architecture.md`](./architecture.md) and [`docs/`](./docs/README.md), including Factory, memory, and API references copied from the original Receipt codebase.

![Receipt chat app screenshot](https://github.com/user-attachments/assets/3b5adbbd-06ef-4e8b-b6ae-7bafc5afdc61)

## Features

- Nested chat branches system with deterministic branch resolution and conflict handling

- BYOK controls (Bring Your Own Key) with organization-level enforcement
- Native provider tools routing and policy-aware tool gating
- ZDR (Zero Data Retention) compliance at provider level
- Team management via organizations, members, invitations, and role-based setting
- Stream resumability with Redis-backed resume lifecycle for reconnecting clients
- Sync-based architecture
- Organization-level model, tool, and compliance policy controls
- File uploads + markdown conversion pipeline supporting PDF, HTML/XML, Office, OpenDocument, CSV, and related document formats
- Vector retrieval pipeline (Qdrant) for attachment-aware RAG
- React Native mobile app currently in development (coming soon)

## Tech Stack

Receipt is centered around this stack:

- [Bun](https://bun.sh/) - runtime, package management, and scripts
- [TanStack Start](https://tanstack.com/start) + [TanStack Router](https://tanstack.com/router) - full-stack React architecture
- [Rocicorp Zero](https://zero.rocicorp.dev/) - Sync-based data model and realtime cache layer
- [Effect](https://effect.website/) - For all the Backend Logic and Services
- [Vercel AI SDK](https://ai-sdk.dev/) - multi-provider AI primitives and streaming
- [Railway](https://railway.com/) - default deployment target

Additional platform technologies:

- [TypeScript](https://www.typescriptlang.org/), [Vite](https://vitejs.dev/), [React 19](https://react.dev/), [Tailwind CSS v4](https://tailwindcss.com/)
- [Better Auth](https://www.better-auth.com/) for auth, organizations, invitations, and roles
- PostgreSQL + Redis for persistence and stream continuity
- Qdrant for vector search/RAG workflows
- Stripe + Resend for billing and email flows

## Self-Hosting

Receipt's canonical self-hosting path is Railway for the app services plus Cloudflare for the markdown-converter Worker.

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy?utm_medium=integration&utm_source=template&utm_campaign=github)

### One-command deploy

The repository includes a CI-safe deployment entrypoint that deploys:

- `receipt-web`
- `receipt-zero-cache`
- `receipt`
- Railway managed `postgres`
- Railway managed `redis`
- the Cloudflare markdown-converter Worker

Embeddings are disabled in this deployment path, so Qdrant is intentionally out of scope for v1.

1. Copy the deploy contract:

```bash
cp deploy/production.env.example deploy/production.env
```

2. Fill in the required secrets and storage settings.

3. Run:

```bash
bun run deploy:all
```

### Requirements

- `bun`
- `docker`
- `node` / `npx`
- Railway access via `RAILWAY_TOKEN`
- Cloudflare access via `CLOUDFLARE_API_TOKEN`
- `OPENAI_API_KEY` for Receipt runtime features
- object storage credentials for either `s3_compatible` or `cloudflare_r2`

### What the script does

- validates env + local toolchain
- runs `bun run receipt:build` and `bun run build`
- validates all three Dockerfiles locally
- creates or reuses Railway services and the Receipt volume
- deploys the markdown Worker and injects its URL/token into the app
- runs `apps/start`'s production-safe `zero:migrate`
- deploys `receipt-zero-cache`, then `receipt`, then `receipt-web`
- runs public smoke checks against `/health`, `/healthz`, `/receipt`, and `/factory`

### What it does not deploy in v1

- Qdrant / embedding infrastructure
- Stripe / cloud billing flows
- Resonate-backed Receipt topology

### Rollback

Rollback is handled in Railway by redeploying the prior release for the affected service:

```bash
npx -y @railway/cli service redeploy <service-name>
```

## Repository Overview

This repository is a Bun + Turborepo monorepo.

- `apps/start/` - Primary Receipt web app (TanStack Start + Vite)
- `packages/ui/` - Shared UI components
- `packages/utils/` - Shared utilities
- `packages/chat-scroll/` - Chat scrolling primitives
- `packages/tailwind-config/` - Shared Tailwind configuration
- `workers/markdown-converter/` - File-to-markdown Cloudflare Worker
- `reference/` - Upstream/reference snapshots (not active app code)

## Local Development

For detailed setup instructions, see **[DEVELOPMENT.md](./DEVELOPMENT.md)**.

For agent-friendly first-time bootstrap, follow the quick start in `DEVELOPMENT.md`, then verify the running stack with `bun run validate:stack` or `VALIDATE_STACK_START=1 bun run validate:stack`.

If you need Factory `computer` execution through the Lima VM on macOS, run `bun run setup:lima` from the repo root and follow the Lima section in [DEVELOPMENT.md](./DEVELOPMENT.md). That path is the Computer Use Receipt workflow in this repo.

### Start the full local stack

To start local Postgres, Receipt, Zero cache, and the Receipt web app together under one foreground supervisor:

```bash
bun run start:all
```

The script writes per-process logs under `.deploy-artifacts/start-all/<timestamp>/` and shuts every child process down when you stop it. Set `START_ALL_POSTGRES=0` if you already have Postgres running, and set `START_ALL_ENV_FILE=/absolute/path/to/.env` if you want to layer in an extra env file before launch.

### Setting up the Markdown Converter Worker (Required for file attachments)

Receipt uses a Cloudflare Worker to convert uploaded files (PDFs, documents, etc.) to markdown. To set it up:

```bash
bun setup:markdown-worker
```

This interactive script will:

1. Check prerequisites (Node.js, wrangler CLI)
2. Authenticate with your Cloudflare account
3. Deploy the worker to Cloudflare
4. Generate and save a secure API token
5. Output the environment variables to add to your `.env` file

**Note:** You'll need a Cloudflare account. The worker runs on Cloudflare's free tier.

## Contributing

Contributions are welcome.

- Keep app-specific changes in `apps/*/src`
- Keep shared logic in `packages/*/src`
- Open an issue for bugs or feature proposals before large changes

## License

Receipt is an open-core repository. The core technology is fully open source
under the GNU Affero General Public License v3.0 (AGPL-3.0), and the
enterprise surface under `apps/start/src/routes/(ee)` and `apps/start/src/ee`
is covered by a separate commercial license.

See [LICENSE](./LICENSE) for the AGPL terms and
[apps/start/src/ee/LICENSE.md](./apps/start/src/ee/LICENSE.md) for the
enterprise license.
