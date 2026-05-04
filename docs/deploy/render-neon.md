# Render + Neon deployment notes (Receipt Factory)

This repo’s canonical deploy path is Railway, but you can deploy on **Render** with a **Neon** Postgres database.

## Prerequisites

- Render CLI: `render`
- Neon CLI: `neonctl`

On macOS:

```bash
brew install render neonctl
```

Authenticate locally:

```bash
render login
neonctl auth
```

## Render blueprint

This repo includes a Render blueprint at `render.yaml` that creates:

- `receipt-web` (TanStack Start web app, port 3000)
- `receipt-zero-cache` (Zero cache, port 4848)
- `receipt` (Receipt runtime + Receipt Connect gateway, port 8787)

Render will ask for environment variables during blueprint creation (or you can set them after creation in the dashboard).

## Neon database

Create a Neon project (or reuse an existing one), then copy a pooled connection string:

```bash
neonctl projects list
neonctl connection-string <project-id> --pooled
```

Set the output value in Render as:

- `ZERO_UPSTREAM_DB` = the Neon connection string

## Minimum env vars to boot

At minimum, set these in Render:

- `BETTER_AUTH_SECRET`
- `BETTER_AUTH_URL`
- `VITE_BETTER_AUTH_URL`
- `ZERO_UPSTREAM_DB` (Neon)
- `VITE_ZERO_CACHE_URL` (URL of the Render `receipt-zero-cache` service)
- `ZERO_QUERY_URL` (usually `https://<receipt-web-host>/api/zero/query`)
- `ZERO_MUTATE_URL` (usually `https://<receipt-web-host>/api/zero/mutate`)
- `OPENAI_API_KEY`

For file uploads / attachments in production, also configure storage + markdown worker vars (see `apps/start/.env.example`).

## Receipt Connect production URLs

The Receipt Connect MVP doc (`docs/receipt-connect-command-proxy-mvp.md`) expects `receipt connect` to resolve production URLs from environment variables (not localhost).

After Render gives you stable URLs, set these on the **`receipt`** service (and anywhere else required by your environment):

- `RECEIPT_CONNECT_GATEWAY_URL` (or `RECEIPT_CONNECT_PROD_GATEWAY_URL`) to your hosted gateway base URL
- `RECEIPT_CONNECT_PROD_URL` (hosted app URL used for browser auth)

