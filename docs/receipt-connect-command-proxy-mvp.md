# Receipt Connect Command Proxy MVP

## Goal

Add a minimal local command bridge for cloud-parallel Receipt workers.

The hosted app, Better Auth setup, UI, job flow, worker orchestration, progress, and receipts already exist in this repo. The missing piece is a local `receipt connect` command that lets cloud workers invoke selected user-local CLIs, such as `aws` or `gh`, using the credentials the user already has on their machine.

This MVP treats the user's logged-in local CLI credentials as the permission boundary. If the user's local `aws`, `gh`, `gcloud`, `az`, or `kubectl` credentials can perform an operation, the proxied command can perform it. If those credentials cannot perform the operation, the command fails normally.

## What We Are Building

Implement the bridge between cloud workers and the user's local credentialed CLIs:

```txt
Cloud worker
  -> aws sts get-caller-identity
  -> VM PATH shim
  -> hosted server proxy router
  -> user's active receipt connect session
  -> local aws CLI runs with user's local credentials
  -> stdout/stderr/exit code stream back to worker
```

This is command-level proxying for advertised local CLI binaries. It is not an AWS protocol proxy, not a generic cloud SDK proxy, and not local worker execution.

## Local vs Remote Boundary

Remote/cloud owns:

- Queueing jobs.
- Running cloud workers.
- Cloning the repo and base branch.
- Running Codex.
- Running installs, builds, tests, and lint checks inside the cloud checkout.
- Editing files.
- Committing changes.
- Pushing result branches.
- Opening PRs when server-side GitHub credentials are available.
- Emitting job progress and receipts.

Local machine owns only:

- Running `receipt connect`.
- Authenticating the CLI session to the hosted app.
- Holding the user's existing CLI credentials.
- Executing requested local CLI commands.
- Streaming command output and exit status back to the server.

Local machine does not:

- Run the cloud worker.
- Run Codex for cloud jobs.
- Upload a repo snapshot.
- Apply patches back from the worker.
- Need local SQLite for cloud execution.
- Need a local VM for cloud execution.

## MVP Flow

```txt
1. User logs into the hosted web app with Better Auth.
2. User runs `receipt connect` locally.
3. CLI authenticates to the hosted app.
4. CLI opens a persistent connection to the server.
5. CLI advertises available local command capabilities:
   - aws
   - gh
   - gcloud
   - az
   - kubectl
6. Existing cloud job flow runs.
7. Worker asks the gateway which connected local CLI capabilities are available for the job's user.
8. Worker generates VM PATH shims for every connected capability.
9. Worker prepends the shim directory to PATH before running Codex/build/test commands.
10. Codex runs normal commands, such as `aws sts get-caller-identity`.
11. The VM shim forwards the command to the hosted proxy router.
12. Server routes the request to the user's active `receipt connect` session.
13. Local machine runs the requested argv command.
14. stdout/stderr/exit code stream back to the worker.
15. The command request and result are recorded in receipts/logs.
16. Worker continues, commits, pushes, and opens a PR or reports the result branch.
```

For MVP, repo and branch selection do not need new UI. Default `baseBranch` to `main` when it is omitted by the existing job flow. Keep the worker contract able to accept `baseBranch` so a repo/branch picker can be added later without reworking worker internals.

## Credential Model

Use the simplest credential model for the first version:

- Better Auth authenticates the user and binds `receipt connect` to that user.
- Local CLI credentials are the authorization boundary for proxied commands.
- AWS access goes through the user's local `aws` CLI.
- GitHub clone/push/PR should prefer the existing hosted GitHub App or OAuth path when available.
- `gh` proxying can be used as a fallback when server-side GitHub credentials are not available.
- Codex/OpenAI should use the hosted server key or BYOK configured in the app. Do not proxy Codex/OpenAI through the local CLI.

No destructive-command policy engine is required for MVP.

## Tenant Storage Model

Hosted Receipt state should be scoped by the existing Better Auth organization model:

```txt
tenantId = active Better Auth organizationId
```

Personal users already receive a default organization, so personal and team work can use the same tenant model.

Each tenant gets isolated Receipt runtime directories:

```txt
<tenantRoot>/<tenantStorageKey>/receipt/       receipt.db and projections
<tenantRoot>/<tenantStorageKey>/repos/         bare repo mirrors
<tenantRoot>/<tenantStorageKey>/worktrees/     per-job worktrees
<tenantRoot>/<tenantStorageKey>/artifacts/     job artifacts
```

The server derives these paths from the authenticated session. Clients never send `dataDir`, SQLite paths, or tenant filesystem paths. When no organization is active, local/self-hosted compatibility falls back to the legacy Receipt data dir.

On signup or organization creation, the Better Auth organization hook should provision this directory tree immediately. Receipt request paths should still tolerate missing directories and create them idempotently, but eager provisioning makes a new workspace ready for jobs as soon as the user lands in the app.

Receipt Connect remains actor-scoped:

```txt
organizationId:
  selects tenant Receipt storage, repo cache, worktrees, and artifacts

job.createdByUserId:
  selects the user's active receipt connect session for local CLI proxying
```

This keeps shared org Receipt state separate from the user-local credential bridge.

## Command Proxy Contract

Requests should be argv-based, not shell-string-based.

```ts
type ProxyCommandRequest = {
  userId: string;
  jobId: string;
  capability: string;
  argv: string[];
  cwd?: string;
  env?: Record<string, string>;
};
```

Example:

```json
{
  "userId": "user_123",
  "jobId": "job_456",
  "capability": "aws",
  "argv": ["sts", "get-caller-identity"]
}
```

Workers normally should not call this contract directly from Codex prompts. The worker should create transparent command shims in the VM, and those shims should call this contract behind the scenes.

Response:

```ts
type ProxyCommandResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
  startedAt: string;
  completedAt: string;
};
```

The server should also support streaming output events so long-running commands can surface progress:

```ts
type ProxyCommandOutputEvent = {
  jobId: string;
  requestId: string;
  stream: "stdout" | "stderr";
  chunk: string;
  observedAt: string;
};
```

## `receipt connect` Responsibilities

Add or update the local CLI command:

```sh
receipt connect
```

Responsibilities:

- Start a CLI login flow against the hosted app.
- Bind the local connection to the Better Auth user.
- Store or reuse the local CLI session token.
- After login succeeds, detect available local binaries with normal PATH lookup.
- Register the discovered capability manifest with the server.
- Maintain a persistent websocket or equivalent control channel.
- Receive command execution requests.
- Execute requested commands locally as argv arrays.
- Stream stdout and stderr back to the server.
- Send final exit code and completion metadata.
- Reconnect cleanly after transient network failures.

Example capability manifest:

```json
{
  "kind": "receipt-connect.capability-manifest",
  "schemaVersion": 1,
  "transport": "receipt-connect",
  "userId": "user_123",
  "organizationId": "org_123",
  "sessionId": "conn_123",
  "status": "online",
  "capabilities": {
    "aws": {
      "command": "aws",
      "path": "/opt/homebrew/bin/aws",
      "source": "local-cli",
      "discoveredAt": "2026-05-03T07:47:23.882Z"
    },
    "git": {
      "command": "git",
      "path": "/usr/bin/git",
      "source": "local-cli",
      "discoveredAt": "2026-05-03T07:47:23.882Z"
    },
    "kubectl": {
      "command": "kubectl",
      "path": "/opt/homebrew/bin/kubectl",
      "source": "local-cli",
      "discoveredAt": "2026-05-03T07:47:23.882Z"
    }
  }
}
```

This manifest is the server-facing storage shape. The server can persist it
under the tenant/user context and expose the same shape to cloud workers. The
worker and Lima VM paths should only use it to decide which command shims to
create; the `path` field documents what was found on the user's machine and is
not executed inside the VM.

For MVP, start with a fixed set of known command names:

- `aws`
- `git`
- `datadog`
- `kubectl`
- `gcloud`

This list is intentionally narrow for the first hosted infra-agent path. Later, make the allowed capability list a per-user or per-organization config in the hosted app so the infra agent knows exactly which command names it may expect for that actor. Explicit `receipt connect --capability <name>` remains available for development and controlled experiments.

Current MVP command surface:

```sh
receipt connect
receipt connect dev
receipt connect local
receipt connect setup --json
receipt proxy exec --capability aws -- sts get-caller-identity
```

`receipt connect` defaults to the production hosted app, but the production URL
is intentionally not packaged until the hosted deployment URL is finalized. It
resolves URLs from config instead of requiring users to paste raw URLs:

- `receipt connect`: production, from `RECEIPT_CONNECT_PROD_GATEWAY_URL`, `RECEIPT_CONNECT_PROD_URL`, or `RECEIPT_CONNECT_URL`; currently fails clearly when no production URL is configured.
- `receipt connect dev`: hosted development/staging, from `RECEIPT_CONNECT_DEV_URL`.
- `receipt connect local`: local developer runtime, defaulting to `http://127.0.0.1:8787` for the gateway and `BETTER_AUTH_URL` or `http://127.0.0.1:3000` for browser auth.

`--server-url` and `--auth-url` remain escape hatches for self-hosted or smoke-test
setups, but they are not the normal user-facing path.

`127.0.0.1:8787` is only the local developer Receipt runtime/gateway used by
`receipt connect local`. Hosted workers must not infer the connect gateway from
localhost. In hosted mode the app and workers use an explicit Receipt Connect
gateway URL, preferably `RECEIPT_CONNECT_GATEWAY_URL` or the environment-specific
`RECEIPT_CONNECT_PROD_GATEWAY_URL`. `RECEIPT_SERVER_URL` is not part of Receipt
Connect resolution. Even when the same hosted process serves jobs and the
Connect gateway, the credential-proxy path must be configured through the
Connect gateway variable so it is an explicit deployment choice.

For local Lima workers on macOS, the VM cannot use `127.0.0.1` to reach the
host's local gateway because that address points back at the guest. Set the
worker-side gateway to the host alias instead:

```sh
RECEIPT_CONNECT_GATEWAY_URL=http://host.lima.internal:8787
```

Hosted cloud workers should use the hosted gateway URL, not the Lima host alias.

`receipt connect` opens the browser login first, then scans the configured local
CLI capability list after the Better Auth callback succeeds. That lets the
registered manifest carry the authenticated `userId`, organization id, session
id, and discovered commands in one server-storable object. `receipt connect
setup` is only a dry-run diagnostic that reports the same manifest shape with
`status: "offline"`; it is not a separate required setup step.

Normal `receipt connect` auth is Better Auth backed:

1. The CLI opens `/api/receipt-connect/cli-login` in the user's browser.
2. The app validates the Better Auth session cookie.
3. The app redirects back to the local CLI callback with a short-lived Receipt Connect JWT.
4. The gateway validates the JWT and derives `userId` from the token `sub` claim.

The CLI must not be trusted to choose its own hosted `userId`. The normal path
does not accept a static shared connect token. `RECEIPT_CONNECT_TOKEN`, where it
appears in worker/shim env, is a transport slot for a short-lived app-issued
Receipt Connect JWT.

The server exposes:

- `GET /connect/ws` for the long-lived local CLI websocket.
- `GET /connect/capabilities` so workers can see active capability names and the current capability manifest.
- `POST /connect/commands` for argv-only command requests routed to the active local session.

These endpoints are a relay, not a remote shell. The hosted Receipt runtime can
host the gateway module, but credentialed commands still execute only inside the
user's `receipt connect` process on the user's machine. The server stores active
sessions, validates actor-scoped JWTs, forwards argv, and records receipts; it
does not run `aws`, `gcloud`, `kubectl`, or other local capabilities itself.

The worker runtime generates transparent PATH shims before Codex starts. If `/connect/capabilities` reports an active `aws` connection, the worker writes:

```txt
<worktree>/.receipt/command-proxy-shims/aws
```

and prepends that directory to `PATH`. If there is no active `aws` capability for the user, the worker does not shadow `aws`; the command either resolves normally in the VM or fails normally as missing.

Automatic worker shims are actor-scoped. The chat/job payload carries the Better Auth user id into the Receipt worker as `RECEIPT_CONNECT_USER_ID`; without that value, the worker does not create proxy shims. The command and capability endpoints also require `userId` so a cloud VM cannot accidentally bind to another user's active `receipt connect` session.

## CLI Login Mechanism

Use Better Auth as the identity layer. The CLI should use a browser or device-code style flow:

```txt
1. `receipt connect` asks the server for a CLI login request.
2. CLI prints and optionally opens a hosted login URL.
3. User completes login in the web app.
4. Server marks the CLI login request approved for that Better Auth user.
5. CLI receives or polls for a session token.
6. CLI stores the token locally.
7. CLI uses the token to open the persistent proxy connection.
```

The important invariant is that each connected CLI session belongs to exactly one hosted app user.

## Server Responsibilities

Add a server-side Receipt Connect Gateway. This can be a module inside the existing hosted app/runtime for MVP, not a separate deployable service.

The gateway is the reverse-command router:

```txt
Cloud worker / VM
  -> Receipt Connect Gateway
  -> user's active receipt connect session
  -> user's local CLI
```

The local machine opens the outbound connection to the hosted server. Cloud workers never connect directly to the user's machine.

Add server-side support for:

- CLI login request creation and completion.
- Connected CLI session registry.
- Session-to-user binding through Better Auth.
- Capability registry per active connection.
- Proxy request routing from worker/job to the right active local session.
- stdout/stderr streaming from local CLI to worker/job logs.
- Final command result delivery.
- Receipt/log creation for proxied command execution.
- Connection heartbeat and disconnect handling.

The server needs to answer:

- Which users have an active `receipt connect` session?
- Which capabilities are available for a user?
- Which job requested a proxied command?
- Which local session executed it?
- What argv was run?
- What stdout/stderr/exit code came back?

## Worker Responsibilities

The worker should make connected local CLIs available transparently in the VM. Codex should not need to know about `receipt connect` or call a special proxy command.

At worker boot:

```txt
1. Ask the Receipt Connect Gateway for this user's active capabilities.
2. Create a shim directory, such as `/opt/receipt-proxy/bin`.
3. Generate one executable shim per connected capability.
4. Prepend the shim directory to PATH for Codex/build/test execution.
5. Run Codex normally.
```

If the user has connected local `aws`, `gh`, and `kubectl`, then the VM should expose:

```txt
/opt/receipt-proxy/bin/aws
/opt/receipt-proxy/bin/gh
/opt/receipt-proxy/bin/kubectl
```

Each shim forwards argv to the proxy layer:

```sh
#!/usr/bin/env sh
exec receipt proxy aws "$@"
```

With PATH configured, Codex and scripts can run normal commands:

```sh
aws sts get-caller-identity
aws cloudformation deploy --stack-name example --template-file template.yml
gh auth status
kubectl get pods
```

Worker behavior:

- Generate shims only for capabilities that are actively connected for the job's user.
- Do not shadow commands that are not connected locally.
- Preserve stdout/stderr/exit semantics so Codex and scripts behave as if the command ran normally.
- Fail clearly if a connected session disappears while a shimmed command is running.
- Keep `receipt proxy <capability> [...args]` as an internal worker helper used by shims, not as the main interface Codex is expected to call.

The clean rule is:

```txt
Connected locally = available in VM.
Not connected locally = leave VM PATH alone.
```

This lets Codex work normally while the VM borrows user-local CLI credentials through `receipt connect`.

## Receipts and Audit Trail

Every proxied command should produce durable evidence:

- Request id.
- Job id.
- User id.
- Connection/session id.
- Capability.
- argv.
- Start time.
- Completion time.
- Exit code.
- stdout/stderr references or captured chunks, following the repo's existing log/receipt conventions.

This is for traceability and debugging, not an MVP permission engine.

## Implementation Phases

1. CLI login and connection
   - Add `receipt connect`.
   - Implement Better Auth-backed CLI login.
   - Open and maintain a persistent server connection.

2. Capability registration
   - Detect fixed known CLIs from PATH.
   - Register capabilities for the authenticated user/session.
   - Expose connection status to the existing server/runtime flow.

3. Command RPC
   - Add server proxy routing.
   - Add local argv execution.
   - Stream stdout/stderr.
   - Return final exit code.
   - Record receipts/logs.

4. Worker integration
   - Add internal `receipt proxy <capability> [...args]` helper used by VM shims.
   - Generate PATH shims for connected capabilities.
   - Prepend the shim directory to PATH before running Codex/build/test commands.
   - Route shimmed proxy requests through the server.
   - Preserve stdout/stderr/exit semantics for Codex and scripts.

5. Existing job flow integration
   - Use the existing UI/job flow.
   - Default base branch to `main` when omitted.
   - Use proxied commands only when credentialed local CLI access is needed.

## Explicit Non-Goals for MVP

Do not build these in the first version:

- AWS protocol-level proxy.
- Fine-grained destructive command policy engine.
- Local repo snapshot upload.
- Dirty patch transfer.
- Local VM execution.
- Patch apply-back to the local machine.
- Local SQLite requirement for cloud execution.
- Full repo/branch picker UI.

## Core Principle

Cloud workers do the work. The local machine only lends already-authenticated command access through `receipt connect`.

Keep the MVP small: Better Auth CLI login, persistent local connection, command proxy routing, VM PATH shims for connected local CLI capabilities, and receipts for traceability.
