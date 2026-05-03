# Receipt Connect Command Proxy MVP

## Goal

Add a minimal local command bridge for cloud-parallel Receipt workers.

The hosted app, Better Auth setup, UI, job flow, worker orchestration, progress, and receipts already exist in this repo. The missing piece is a local `receipt connect` command that lets cloud workers invoke selected user-local CLIs, such as `aws` or `gh`, using the credentials the user already has on their machine.

This MVP treats the user's logged-in local CLI credentials as the permission boundary. If the user's local `aws`, `gh`, `gcloud`, `az`, or `kubectl` credentials can perform an operation, the proxied command can perform it. If those credentials cannot perform the operation, the command fails normally.

## What We Are Building

Implement the bridge between cloud workers and the user's local credentialed CLIs:

```txt
Cloud worker
  -> receipt proxy aws sts get-caller-identity
  -> hosted server proxy router
  -> user's active receipt connect session
  -> local aws CLI runs with user's local credentials
  -> stdout/stderr/exit code stream back to worker
```

This is command-level proxying for known local CLI binaries. It is not an AWS protocol proxy, not a generic cloud SDK proxy, and not local worker execution.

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
7. Worker executes normal local/cloud commands inside the remote checkout.
8. When worker needs user-local credentialed CLI access, it calls:
   receipt proxy <capability> [...args]
9. Server routes the request to the user's active `receipt connect` session.
10. Local machine runs the requested argv command.
11. stdout/stderr/exit code stream back to the worker.
12. The command request and result are recorded in receipts/logs.
13. Worker continues, commits, pushes, and opens a PR or reports the result branch.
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
  "argv": ["aws", "sts", "get-caller-identity"]
}
```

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
- Detect available local binaries with normal PATH lookup.
- Register available capabilities with the server.
- Maintain a persistent websocket or equivalent control channel.
- Receive command execution requests.
- Execute requested commands locally as argv arrays.
- Stream stdout and stderr back to the server.
- Send final exit code and completion metadata.
- Reconnect cleanly after transient network failures.

Example capability registration:

```json
{
  "sessionId": "conn_123",
  "capabilities": {
    "aws": {
      "enabled": true,
      "path": "/opt/homebrew/bin/aws"
    },
    "gh": {
      "enabled": true,
      "path": "/opt/homebrew/bin/gh"
    },
    "kubectl": {
      "enabled": true,
      "path": "/opt/homebrew/bin/kubectl"
    }
  }
}
```

For MVP, the capability list can be built from a fixed set of known command names:

- `aws`
- `gh`
- `gcloud`
- `az`
- `kubectl`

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

Add a worker-visible command:

```sh
receipt proxy <capability> [...args]
```

Examples:

```sh
receipt proxy aws sts get-caller-identity
receipt proxy aws cloudformation deploy --stack-name example --template-file template.yml
receipt proxy gh auth status
```

Worker behavior:

- Build a proxy request from the command args.
- Send it to the hosted server with job/user context.
- Stream command output back into the worker process.
- Exit with the same exit code as the local command.
- Fail clearly if the user has no active `receipt connect` session or the capability is unavailable.

This lets Codex use the proxy explicitly without pretending the remote VM has the user's credentials installed locally.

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
   - Add `receipt proxy <capability> [...args]`.
   - Route proxy requests through the server.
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
- Transparent CLI shims for every tool.
- Full repo/branch picker UI.

## Core Principle

Cloud workers do the work. The local machine only lends already-authenticated command access through `receipt connect`.

Keep the MVP small: Better Auth CLI login, persistent local connection, command proxy routing, worker-side `receipt proxy`, and receipts for traceability.
