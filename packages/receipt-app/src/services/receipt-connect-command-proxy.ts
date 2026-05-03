import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type ReceiptConnectCapabilityStatus = {
  readonly command: string;
  readonly path?: string;
  readonly source?: "local-cli";
  readonly discoveredAt?: string;
};

export type ReceiptConnectCapabilityManifest = {
  readonly kind: "receipt-connect.capability-manifest";
  readonly schemaVersion: 1;
  readonly transport: "receipt-connect";
  readonly userId?: string;
  readonly organizationId?: string;
  readonly sessionId?: string;
  readonly status?: "online" | "offline";
  readonly connectedAt?: string;
  readonly lastSeenAt?: string;
  readonly capabilities: Readonly<Record<string, ReceiptConnectCapabilityStatus>>;
};

export type ReceiptConnectSessionSnapshot = {
  readonly sessionId: string;
  readonly userId: string;
  readonly organizationId?: string;
  readonly connectedAt: string;
  readonly lastSeenAt: string;
  readonly capabilities: Readonly<Record<string, ReceiptConnectCapabilityStatus>>;
  readonly manifest: ReceiptConnectCapabilityManifest;
};

export type ReceiptProxyCommandRequest = {
  readonly requestId?: string;
  readonly userId?: string;
  readonly capability: string;
  readonly argv: ReadonlyArray<string>;
  readonly timeoutMs?: number;
};

export type ReceiptProxyCommandResult = {
  readonly requestId: string;
  readonly sessionId: string;
  readonly capability: string;
  readonly exitCode: number;
  readonly signal?: string;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: string;
  readonly durationMs: number;
};

type ReceiptConnectSocket = {
  readonly send: (data: string) => void;
};

type PendingCommand = {
  readonly resolve: (result: ReceiptProxyCommandResult) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
};

type ConnectedSession = {
  readonly sessionId: string;
  readonly userId: string;
  readonly organizationId?: string;
  readonly connectedAt: string;
  lastSeenAt: string;
  readonly capabilities: Readonly<Record<string, ReceiptConnectCapabilityStatus>>;
  readonly socket: ReceiptConnectSocket;
  readonly pending: Map<string, PendingCommand>;
};

type ClientMessage =
  | {
      readonly type: "command.result";
      readonly requestId: string;
      readonly exitCode?: number;
      readonly signal?: string;
      readonly stdout?: string;
      readonly stderr?: string;
      readonly error?: string;
      readonly durationMs?: number;
    }
  | {
      readonly type: "heartbeat";
    };

const DEFAULT_PROXY_TIMEOUT_MS = 10 * 60_000;
const MAX_PROXY_TIMEOUT_MS = 60 * 60_000;
const MAX_PROXY_OUTPUT_BYTES = 10 * 1024 * 1024;

export const DEFAULT_RECEIPT_CONNECT_COMMANDS = [
  "aws",
  "git",
  "datadog",
  "kubectl",
  "gcloud",
] as const;

export type ReceiptConnectTargetName = "prod" | "dev" | "local";

export type ReceiptConnectEndpoint = {
  readonly name: ReceiptConnectTargetName | "custom";
  readonly serverUrl: string;
  readonly authUrl: string;
};

const normalizeCommandName = (value: string | undefined): string | undefined => {
  const normalized = value?.trim();
  if (!normalized || !/^[a-zA-Z0-9._+-]+$/.test(normalized)) return undefined;
  if (normalized.includes("/") || normalized.includes("\\")) return undefined;
  return normalized;
};

const normalizeTimeoutMs = (value: number | undefined): number => {
  if (!Number.isFinite(value) || !value || value <= 0) return DEFAULT_PROXY_TIMEOUT_MS;
  return Math.max(1_000, Math.min(Math.floor(value), MAX_PROXY_TIMEOUT_MS));
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

const asStringArray = (value: unknown): ReadonlyArray<string> | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value
    : undefined;

const commandRequestId = (): string =>
  `cmd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

const envString = (...keys: ReadonlyArray<string>): string | undefined => {
  for (const key of keys) {
    const value = process.env[key]?.trim();
    if (value) return value;
  }
  return undefined;
};

const normalizeUrl = (url: string): string => url.trim().replace(/\/+$/, "");

const looksLikeUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

const normalizeReceiptConnectCapabilityStatus = (
  key: string,
  value: unknown,
  discoveredAt?: string,
): ReceiptConnectCapabilityStatus | undefined => {
  const capability = normalizeCommandName(key);
  if (!capability) return undefined;
  const record = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const command = normalizeCommandName(
    typeof record.command === "string" ? record.command : capability,
  );
  if (!command) return undefined;
  return {
    command,
    path: typeof record.path === "string" && record.path.trim() ? record.path.trim() : undefined,
    source: "local-cli",
    discoveredAt: typeof record.discoveredAt === "string" && record.discoveredAt.trim()
      ? record.discoveredAt.trim()
      : discoveredAt,
  };
};

export const normalizeReceiptConnectCapabilities = (
  capabilities: Readonly<Record<string, ReceiptConnectCapabilityStatus>>,
  discoveredAt?: string,
): Readonly<Record<string, ReceiptConnectCapabilityStatus>> => {
  const normalized: Record<string, ReceiptConnectCapabilityStatus> = {};
  for (const [key, value] of Object.entries(capabilities)) {
    const capability = normalizeCommandName(key);
    if (!capability) continue;
    const status = normalizeReceiptConnectCapabilityStatus(capability, value, discoveredAt);
    if (status) normalized[capability] = status;
  }
  return normalized;
};

export const createReceiptConnectCapabilityManifest = (input: {
  readonly userId?: string;
  readonly organizationId?: string;
  readonly sessionId?: string;
  readonly status?: "online" | "offline";
  readonly connectedAt?: string;
  readonly lastSeenAt?: string;
  readonly discoveredAt?: string;
  readonly capabilities: Readonly<Record<string, ReceiptConnectCapabilityStatus>>;
}): ReceiptConnectCapabilityManifest => ({
  kind: "receipt-connect.capability-manifest",
  schemaVersion: 1,
  transport: "receipt-connect",
  userId: input.userId?.trim() || undefined,
  organizationId: input.organizationId?.trim() || undefined,
  sessionId: input.sessionId?.trim() || undefined,
  status: input.status,
  connectedAt: input.connectedAt,
  lastSeenAt: input.lastSeenAt,
  capabilities: normalizeReceiptConnectCapabilities(
    input.capabilities,
    input.discoveredAt,
  ),
});

export const parseReceiptConnectCapabilityManifest = (
  raw: unknown,
): ReceiptConnectCapabilityManifest | undefined => {
  const record = raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : undefined;
  if (!record) return undefined;
  const capabilitiesRecord = asRecord(record.capabilities);
  if (!capabilitiesRecord) return undefined;
  const capabilities: Record<string, ReceiptConnectCapabilityStatus> = {};
  for (const [key, value] of Object.entries(capabilitiesRecord)) {
    const status = normalizeReceiptConnectCapabilityStatus(key, value);
    const capability = normalizeCommandName(key);
    if (capability && status) capabilities[capability] = status;
  }
  return createReceiptConnectCapabilityManifest({
    userId: asString(record.userId),
    organizationId: asString(record.organizationId),
    sessionId: asString(record.sessionId),
    status: record.status === "online" || record.status === "offline" ? record.status : undefined,
    connectedAt: asString(record.connectedAt),
    lastSeenAt: asString(record.lastSeenAt),
    capabilities,
  });
};

export const normalizeReceiptConnectTargetName = (
  value: string | undefined,
): ReceiptConnectTargetName | undefined => {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === "prod" || normalized === "production") return "prod";
  if (normalized === "dev" || normalized === "development" || normalized === "staging") return "dev";
  if (normalized === "local" || normalized === "localhost") return "local";
  return undefined;
};

export const resolveReceiptConnectEndpoint = (input: {
  readonly target?: string;
  readonly serverUrl?: string;
  readonly authUrl?: string;
} = {}): ReceiptConnectEndpoint => {
  const rawTarget = input.target?.trim();
  const target = normalizeReceiptConnectTargetName(rawTarget) ?? "prod";
  if (rawTarget && !normalizeReceiptConnectTargetName(rawTarget) && !looksLikeUrl(rawTarget)) {
    throw new Error("receipt connect target must be prod, dev, local, or an http(s) URL");
  }

  const explicitServerUrl = input.serverUrl?.trim() || (rawTarget && looksLikeUrl(rawTarget) ? rawTarget : undefined);
  if (explicitServerUrl) {
    const serverUrl = normalizeUrl(explicitServerUrl);
    return {
      name: "custom",
      serverUrl,
      authUrl: normalizeUrl(input.authUrl?.trim() || serverUrl),
    };
  }

  if (target === "local") {
    const serverUrl = normalizeUrl(
      envString(
        "RECEIPT_CONNECT_LOCAL_SERVER_URL",
        "RECEIPT_CONNECT_GATEWAY_URL",
        "RECEIPT_PROXY_SERVER_URL",
      )
        || `http://127.0.0.1:${process.env.RECEIPT_PORT?.trim() || process.env.PORT?.trim() || "8787"}`,
    );
    const authUrl = normalizeUrl(
      input.authUrl?.trim()
        || envString("RECEIPT_CONNECT_LOCAL_AUTH_URL", "RECEIPT_AUTH_URL", "BETTER_AUTH_URL", "VITE_BETTER_AUTH_URL")
        || `http://127.0.0.1:${process.env.WEB_PORT?.trim() || "3000"}`,
    );
    return { name: "local", serverUrl, authUrl };
  }

  const prefix = target === "dev" ? "DEV" : "PROD";
  const serverUrl = input.authUrl?.trim()
    ? envString(
      `RECEIPT_CONNECT_${prefix}_GATEWAY_URL`,
      `RECEIPT_CONNECT_${prefix}_SERVER_URL`,
      `RECEIPT_CONNECT_${prefix}_URL`,
    )
    : envString(
      `RECEIPT_CONNECT_${prefix}_GATEWAY_URL`,
      `RECEIPT_CONNECT_${prefix}_SERVER_URL`,
      `RECEIPT_CONNECT_${prefix}_URL`,
      target === "prod" ? "RECEIPT_CONNECT_URL" : "RECEIPT_CONNECT_DEV_URL",
      target === "prod" ? "RECEIPT_APP_URL" : "RECEIPT_DEV_APP_URL",
    );
  if (!serverUrl) {
    throw new Error(
      target === "prod"
        ? "receipt connect production URL is not configured yet. Set RECEIPT_CONNECT_PROD_GATEWAY_URL, RECEIPT_CONNECT_PROD_URL, or RECEIPT_CONNECT_URL."
        : "receipt connect dev URL is not configured. Set RECEIPT_CONNECT_DEV_GATEWAY_URL or RECEIPT_CONNECT_DEV_URL.",
    );
  }
  return {
    name: target,
    serverUrl: normalizeUrl(serverUrl),
    authUrl: normalizeUrl(input.authUrl?.trim() || envString(
      `RECEIPT_CONNECT_${prefix}_AUTH_URL`,
      `RECEIPT_CONNECT_${prefix}_URL`,
      target === "prod" ? "RECEIPT_CONNECT_URL" : "RECEIPT_CONNECT_DEV_URL",
      target === "prod" ? "RECEIPT_APP_URL" : "RECEIPT_DEV_APP_URL",
    ) || serverUrl),
  };
};

export const normalizeReceiptConnectServerUrl = (serverUrl: string | undefined): string => {
  const raw =
    serverUrl?.trim()
    || process.env.RECEIPT_CONNECT_GATEWAY_URL?.trim()
    || process.env.RECEIPT_PROXY_SERVER_URL?.trim()
    || `http://127.0.0.1:${process.env.PORT ?? "8787"}`;
  return normalizeUrl(raw);
};

export const receiptConnectTokenHeaders = (
  token: string | undefined,
): Record<string, string> => {
  const normalized = token?.trim();
  return normalized ? { Authorization: `Bearer ${normalized}` } : {};
};

export const receiptConnectUserId = (value: string | undefined): string =>
  value?.trim()
  || process.env.RECEIPT_CONNECT_USER_ID?.trim()
  || process.env.USER?.trim()
  || os.userInfo().username
  || "local-user";

export const createReceiptConnectGateway = () => {
  const sessions = new Map<string, ConnectedSession>();

  const sessionManifest = (session: ConnectedSession): ReceiptConnectCapabilityManifest =>
    createReceiptConnectCapabilityManifest({
      userId: session.userId,
      organizationId: session.organizationId,
      sessionId: session.sessionId,
      status: "online",
      connectedAt: session.connectedAt,
      lastSeenAt: session.lastSeenAt,
      capabilities: session.capabilities,
    });

  const snapshot = (userId?: string): ReadonlyArray<ReceiptConnectSessionSnapshot> =>
    [...sessions.values()]
      .filter((session) => !userId || session.userId === userId)
      .map((session) => ({
        sessionId: session.sessionId,
        userId: session.userId,
        organizationId: session.organizationId,
        connectedAt: session.connectedAt,
        lastSeenAt: session.lastSeenAt,
        capabilities: session.capabilities,
        manifest: sessionManifest(session),
      }));

  const manifest = (userId: string): ReceiptConnectCapabilityManifest => {
    const matching = [...sessions.values()].filter((session) => session.userId === userId);
    const capabilities: Record<string, ReceiptConnectCapabilityStatus> = {};
    for (const session of matching) {
      for (const [capability, status] of Object.entries(session.capabilities)) {
        capabilities[capability] = status;
      }
    }
    const connectedAt = matching
      .map((session) => session.connectedAt)
      .sort()[0];
    const lastSeenAt = matching
      .map((session) => session.lastSeenAt)
      .sort()
      .at(-1);
    return createReceiptConnectCapabilityManifest({
      userId,
      organizationId: matching.find((session) => session.organizationId)?.organizationId,
      status: matching.length > 0 ? "online" : "offline",
      connectedAt,
      lastSeenAt,
      capabilities,
    });
  };

  const activeCapabilities = (userId?: string): ReadonlyArray<string> => {
    const names = new Set<string>();
    for (const session of sessions.values()) {
      if (userId && session.userId !== userId) continue;
      for (const capability of Object.keys(session.capabilities)) {
        names.add(capability);
      }
    }
    return [...names].sort();
  };

  const register = (input: {
    readonly sessionId: string;
    readonly userId: string;
    readonly organizationId?: string;
    readonly capabilities: Readonly<Record<string, ReceiptConnectCapabilityStatus>>;
    readonly socket: ReceiptConnectSocket;
  }): void => {
    const prior = sessions.get(input.sessionId);
    if (prior) {
      for (const pending of prior.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("receipt connect session was replaced"));
      }
    }
    const now = new Date().toISOString();
    sessions.set(input.sessionId, {
      sessionId: input.sessionId,
      userId: input.userId,
      organizationId: input.organizationId?.trim() || undefined,
      connectedAt: now,
      lastSeenAt: now,
      capabilities: normalizeReceiptConnectCapabilities(input.capabilities, now),
      socket: input.socket,
      pending: new Map(),
    });
  };

  const unregister = (sessionId: string): void => {
    const session = sessions.get(sessionId);
    if (!session) return;
    sessions.delete(sessionId);
    for (const pending of session.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("receipt connect session disconnected"));
    }
    session.pending.clear();
  };

  const handleClientMessage = (sessionId: string, raw: unknown): void => {
    const session = sessions.get(sessionId);
    if (!session) return;
    session.lastSeenAt = new Date().toISOString();

    const parsed = typeof raw === "string"
      ? JSON.parse(raw) as unknown
      : raw instanceof Uint8Array
        ? JSON.parse(new TextDecoder().decode(raw)) as unknown
        : raw;
    const message = asRecord(parsed) as ClientMessage | undefined;
    if (!message) return;
    if (message.type === "heartbeat") return;
    if (message.type !== "command.result") return;

    const requestId = asString(message.requestId);
    if (!requestId) return;
    const pending = session.pending.get(requestId);
    if (!pending) return;
    session.pending.delete(requestId);
    clearTimeout(pending.timer);
    pending.resolve({
      requestId,
      sessionId: session.sessionId,
      capability: "",
      exitCode: typeof message.exitCode === "number" ? message.exitCode : 1,
      signal: asString(message.signal),
      stdout: typeof message.stdout === "string" ? message.stdout : "",
      stderr: typeof message.stderr === "string" ? message.stderr : "",
      error: asString(message.error),
      durationMs: typeof message.durationMs === "number" ? message.durationMs : 0,
    });
  };

  const execute = async (
    request: ReceiptProxyCommandRequest,
  ): Promise<ReceiptProxyCommandResult> => {
    const capability = normalizeCommandName(request.capability);
    if (!capability) throw new Error("invalid receipt connect capability");
    const argv = [...request.argv];
    if (!argv.every((item) => typeof item === "string")) {
      throw new Error("proxy argv must be an array of strings");
    }
    const session = [...sessions.values()].find((candidate) =>
      (!request.userId || candidate.userId === request.userId) &&
      Boolean(candidate.capabilities[capability])
    );
    if (!session) {
      throw new Error(`no active receipt connect session for '${capability}'`);
    }

    const requestId = request.requestId?.trim() || commandRequestId();
    const timeoutMs = normalizeTimeoutMs(request.timeoutMs);
    const startedAt = Date.now();
    const result = await new Promise<ReceiptProxyCommandResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(requestId);
        reject(new Error(`receipt proxy command timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      session.pending.set(requestId, { resolve, reject, timer });
      session.socket.send(JSON.stringify({
        type: "command.request",
        requestId,
        capability,
        argv,
        timeoutMs,
      }));
    });

    return {
      ...result,
      requestId,
      sessionId: session.sessionId,
      capability,
      durationMs: result.durationMs || Date.now() - startedAt,
    };
  };

  return {
    activeCapabilities,
    execute,
    handleClientMessage,
    manifest,
    register,
    snapshot,
    unregister,
  };
};

export type ReceiptConnectGateway = ReturnType<typeof createReceiptConnectGateway>;

const appendOutput = (current: string, next: Buffer): string => {
  if (Buffer.byteLength(current, "utf-8") >= MAX_PROXY_OUTPUT_BYTES) return current;
  const appended = current + next.toString("utf-8");
  if (Buffer.byteLength(appended, "utf-8") <= MAX_PROXY_OUTPUT_BYTES) return appended;
  return appended.slice(0, MAX_PROXY_OUTPUT_BYTES);
};

export const executeLocalReceiptProxyCommand = async (input: {
  readonly requestId: string;
  readonly capability: string;
  readonly argv: ReadonlyArray<string>;
  readonly timeoutMs?: number;
}): Promise<Omit<ReceiptProxyCommandResult, "sessionId">> => {
  const command = normalizeCommandName(input.capability);
  if (!command) throw new Error("invalid receipt connect capability");
  const startedAt = Date.now();
  const timeoutMs = normalizeTimeoutMs(input.timeoutMs);

  return await new Promise((resolve) => {
    const child = spawn(command, [...input.argv], {
      cwd: process.env.RECEIPT_CONNECT_CWD?.trim() || process.cwd(),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      child.kill("SIGTERM");
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout = appendOutput(stdout, chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = appendOutput(stderr, chunk);
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        requestId: input.requestId,
        capability: command,
        exitCode: 127,
        stdout,
        stderr: stderr || error.message,
        error: error.message,
        durationMs: Date.now() - startedAt,
      });
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        requestId: input.requestId,
        capability: command,
        exitCode: code ?? (signal ? 143 : 1),
        signal: signal ?? undefined,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
      });
    });
  });
};

export const detectReceiptConnectCapabilities = async (input: {
  readonly commands?: ReadonlyArray<string>;
  readonly runner?: (command: string) => Promise<string | undefined>;
} = {}): Promise<Readonly<Record<string, ReceiptConnectCapabilityStatus>>> => {
  const runner = input.runner ?? (async (command: string) => {
    const child = spawn("/usr/bin/env", ["sh", "-c", `command -v "${command}"`], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf-8");
    });
    const code = await new Promise<number | null>((resolve) => {
      child.on("error", () => resolve(127));
      child.on("close", (exitCode) => resolve(exitCode));
    });
    return code === 0 ? stdout.trim() || undefined : undefined;
  });
  const capabilities: Record<string, ReceiptConnectCapabilityStatus> = {};
  const discoveredAt = new Date().toISOString();
  for (const raw of input.commands ?? DEFAULT_RECEIPT_CONNECT_COMMANDS) {
    const command = normalizeCommandName(raw);
    if (!command) continue;
    const found = await runner(command).catch(() => undefined);
    if (found) {
      capabilities[command] = {
        command,
        path: found,
        source: "local-cli",
        discoveredAt,
      };
    }
  }
  return capabilities;
};

export const connectReceiptCommandProxy = async (input: {
  readonly serverUrl?: string;
  readonly token?: string;
  readonly userId?: string;
  readonly organizationId?: string;
  readonly sessionId?: string;
  readonly capabilities?: Readonly<Record<string, ReceiptConnectCapabilityStatus>>;
  readonly onStatus?: (message: string) => void;
}): Promise<void> => {
  const serverUrl = normalizeReceiptConnectServerUrl(input.serverUrl);
  const userId = receiptConnectUserId(input.userId);
  const sessionId =
    input.sessionId?.trim()
    || `conn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const capabilities = input.capabilities ?? await detectReceiptConnectCapabilities();
  const capabilityNames = Object.keys(capabilities).sort();
  if (capabilityNames.length === 0) {
    throw new Error("no supported local CLI capabilities were found");
  }
  const manifest = createReceiptConnectCapabilityManifest({
    userId,
    organizationId: input.organizationId,
    sessionId,
    status: "online",
    capabilities,
  });

  const wsUrl = new URL(`${serverUrl}/connect/ws`);
  wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
  wsUrl.searchParams.set("userId", userId);
  wsUrl.searchParams.set("sessionId", sessionId);
  wsUrl.searchParams.set("manifest", JSON.stringify(manifest));
  const token = input.token?.trim();
  if (token) wsUrl.searchParams.set("token", token);

  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let opened = false;
    const heartbeat = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "heartbeat" }));
      }
    }, 20_000);

    ws.addEventListener("open", () => {
      opened = true;
      input.onStatus?.(
        `receipt connect active: ${capabilityNames.join(", ")}`,
      );
      input.onStatus?.("receipt connect waiting for cloud worker commands. Press Ctrl-C to disconnect.");
    });
    ws.addEventListener("message", (event) => {
      void (async () => {
        const message = asRecord(JSON.parse(String(event.data)));
        if (message?.type !== "command.request") return;
        const requestId = asString(message.requestId);
        const capability = asString(message.capability);
        const argv = asStringArray(message.argv);
        if (!requestId || !capability || !argv) return;
        input.onStatus?.(`receipt connect running: ${capability}`);
        const result = await executeLocalReceiptProxyCommand({
          requestId,
          capability,
          argv,
          timeoutMs: typeof message.timeoutMs === "number" ? message.timeoutMs : undefined,
        });
        ws.send(JSON.stringify({ type: "command.result", ...result }));
        input.onStatus?.(`receipt connect completed: ${capability} exit ${result.exitCode}`);
      })().catch((error) => {
        input.onStatus?.(`receipt connect command failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    });
    ws.addEventListener("error", () => {
      clearInterval(heartbeat);
      if (!opened) reject(new Error(`failed to connect to ${serverUrl}`));
    });
    ws.addEventListener("close", () => {
      clearInterval(heartbeat);
      if (!opened) {
        reject(new Error(`failed to connect to ${serverUrl}`));
        return;
      }
      input.onStatus?.("receipt connect disconnected.");
      resolve();
    });
  });
};

export const fetchReceiptConnectActiveCapabilities = async (input: {
  readonly serverUrl?: string;
  readonly token?: string;
  readonly userId?: string;
}): Promise<ReadonlyArray<string>> => {
  const url = new URL(`${normalizeReceiptConnectServerUrl(input.serverUrl)}/connect/capabilities`);
  const userId = input.userId?.trim() || process.env.RECEIPT_CONNECT_USER_ID?.trim();
  if (userId) url.searchParams.set("userId", userId);
  const response = await fetch(url, {
    headers: receiptConnectTokenHeaders(input.token),
  });
  if (!response.ok) return [];
  const body = asRecord(await response.json().catch(() => undefined));
  const capabilities = asStringArray(body?.capabilities);
  return capabilities ?? [];
};

export const fetchReceiptConnectCapabilityManifest = async (input: {
  readonly serverUrl?: string;
  readonly token?: string;
  readonly userId?: string;
}): Promise<ReceiptConnectCapabilityManifest | undefined> => {
  const url = new URL(`${normalizeReceiptConnectServerUrl(input.serverUrl)}/connect/capabilities`);
  const userId = input.userId?.trim() || process.env.RECEIPT_CONNECT_USER_ID?.trim();
  if (userId) url.searchParams.set("userId", userId);
  const response = await fetch(url, {
    headers: receiptConnectTokenHeaders(input.token),
  });
  if (!response.ok) return undefined;
  const body = asRecord(await response.json().catch(() => undefined));
  return parseReceiptConnectCapabilityManifest(body?.manifest);
};

export const executeReceiptProxyCommand = async (input: {
  readonly serverUrl?: string;
  readonly token?: string;
  readonly userId?: string;
  readonly capability: string;
  readonly argv: ReadonlyArray<string>;
  readonly timeoutMs?: number;
}): Promise<ReceiptProxyCommandResult> => {
  const userId = receiptConnectUserId(input.userId);
  const response = await fetch(`${normalizeReceiptConnectServerUrl(input.serverUrl)}/connect/commands`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...receiptConnectTokenHeaders(input.token),
    },
    body: JSON.stringify({
      userId,
      capability: input.capability,
      argv: input.argv,
      timeoutMs: input.timeoutMs,
    }),
  });
  const body = asRecord(await response.json().catch(() => undefined));
  if (!response.ok) {
    throw new Error(asString(body?.error) ?? `receipt proxy failed with HTTP ${response.status}`);
  }
  return body as unknown as ReceiptProxyCommandResult;
};

const receiptCliPath = (): string =>
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "cli.ts");

const shellQuote = (value: string): string =>
  `'${value.replace(/'/g, "'\\''")}'`;

export const writeReceiptProxyShims = async (input: {
  readonly shimDir: string;
  readonly capabilities: ReadonlyArray<string>;
  readonly serverUrl?: string;
  readonly token?: string;
  readonly userId?: string;
  readonly cliPath?: string;
}): Promise<ReadonlyArray<string>> => {
  await fs.mkdir(input.shimDir, { recursive: true });
  const created: string[] = [];
  for (const raw of input.capabilities) {
    const capability = normalizeCommandName(raw);
    if (!capability) continue;
    const target = path.join(input.shimDir, capability);
    const body = [
      "#!/bin/sh",
      `export RECEIPT_CONNECT_GATEWAY_URL=${shellQuote(normalizeReceiptConnectServerUrl(input.serverUrl))}`,
      ...(input.token ? [`export RECEIPT_CONNECT_TOKEN=${shellQuote(input.token)}`] : []),
      ...(input.userId ? [`export RECEIPT_CONNECT_USER_ID=${shellQuote(input.userId)}`] : []),
      `exec bun ${shellQuote(input.cliPath ?? receiptCliPath())} proxy exec --capability ${shellQuote(capability)} -- "$@"`,
      "",
    ].join("\n");
    await fs.writeFile(target, body, { encoding: "utf-8", mode: 0o755 });
    await fs.chmod(target, 0o755);
    created.push(target);
  }
  return created;
};
