import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "bun:test";

import {
  createReceiptConnectCapabilityManifest,
  createReceiptConnectGateway,
  DEFAULT_RECEIPT_CONNECT_COMMANDS,
  detectReceiptConnectCapabilities,
  parseReceiptConnectCapabilityManifest,
  resolveReceiptConnectEndpoint,
  writeReceiptProxyShims,
} from "./receipt-connect-command-proxy";

const tmpDirs: string[] = [];
const originalConnectEnv = {
  RECEIPT_CONNECT_PROD_GATEWAY_URL: process.env.RECEIPT_CONNECT_PROD_GATEWAY_URL,
  RECEIPT_CONNECT_PROD_URL: process.env.RECEIPT_CONNECT_PROD_URL,
  RECEIPT_CONNECT_DEV_URL: process.env.RECEIPT_CONNECT_DEV_URL,
  RECEIPT_CONNECT_GATEWAY_URL: process.env.RECEIPT_CONNECT_GATEWAY_URL,
  RECEIPT_CONNECT_LOCAL_SERVER_URL: process.env.RECEIPT_CONNECT_LOCAL_SERVER_URL,
  RECEIPT_CONNECT_LOCAL_AUTH_URL: process.env.RECEIPT_CONNECT_LOCAL_AUTH_URL,
  RECEIPT_PROXY_SERVER_URL: process.env.RECEIPT_PROXY_SERVER_URL,
  RECEIPT_SERVER_URL: process.env.RECEIPT_SERVER_URL,
};

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((dir) =>
    fs.rm(dir, { recursive: true, force: true })
  ));
  for (const [key, value] of Object.entries(originalConnectEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

describe("Receipt Connect command proxy", () => {
  it("keeps the automatic MVP capability scan narrow", () => {
    expect([...DEFAULT_RECEIPT_CONNECT_COMMANDS]).toEqual([
      "aws",
      "git",
      "datadog",
      "kubectl",
      "gcloud",
    ]);
  });

  it("routes argv-only command requests to an active capability session", async () => {
    const gateway = createReceiptConnectGateway();
    const sent: string[] = [];

    gateway.register({
      sessionId: "session-1",
      userId: "user-1",
      capabilities: {
        aws: { command: "aws", path: "/usr/local/bin/aws" },
      },
      socket: {
        send: (data) => {
          sent.push(data);
        },
      },
    });

    const pending = gateway.execute({
      userId: "user-1",
      capability: "aws",
      argv: ["sts", "get-caller-identity"],
      timeoutMs: 1_000,
    });

    const request = JSON.parse(sent[0] ?? "{}") as {
      readonly requestId: string;
      readonly capability: string;
      readonly argv: readonly string[];
    };
    expect(request.capability).toBe("aws");
    expect(request.argv).toEqual(["sts", "get-caller-identity"]);

    gateway.handleClientMessage("session-1", JSON.stringify({
      type: "command.result",
      requestId: request.requestId,
      exitCode: 0,
      stdout: "{\"Account\":\"123\"}\n",
      stderr: "",
      durationMs: 12,
    }));

    await expect(pending).resolves.toMatchObject({
      sessionId: "session-1",
      capability: "aws",
      exitCode: 0,
      stdout: "{\"Account\":\"123\"}\n",
    });
  });

  it("only detects commands that are available locally", async () => {
    const capabilities = await detectReceiptConnectCapabilities({
      commands: ["aws", "missing"],
      runner: async (command) =>
        command === "aws" ? "/opt/homebrew/bin/aws" : undefined,
    });

    expect(Object.keys(capabilities)).toEqual(["aws"]);
    expect(capabilities.aws?.path).toBe("/opt/homebrew/bin/aws");
    expect(capabilities.aws?.source).toBe("local-cli");
  });

  it("uses one manifest shape for local discovery and server registration", () => {
    const manifest = createReceiptConnectCapabilityManifest({
      userId: "user-1",
      organizationId: "org-1",
      sessionId: "session-1",
      status: "online",
      capabilities: {
        aws: { command: "aws", path: "/usr/local/bin/aws" },
      },
    });

    expect(manifest).toMatchObject({
      kind: "receipt-connect.capability-manifest",
      schemaVersion: 1,
      transport: "receipt-connect",
      userId: "user-1",
      organizationId: "org-1",
      sessionId: "session-1",
      status: "online",
      capabilities: {
        aws: {
          command: "aws",
          path: "/usr/local/bin/aws",
          source: "local-cli",
        },
      },
    });
    expect(parseReceiptConnectCapabilityManifest(manifest)).toEqual(manifest);
  });

  it("resolves receipt connect target names from config", () => {
    process.env.RECEIPT_CONNECT_PROD_GATEWAY_URL = "https://connect.receipt.example.com/";
    process.env.RECEIPT_CONNECT_PROD_URL = "https://receipt.example.com/";
    process.env.RECEIPT_CONNECT_DEV_URL = "https://dev.receipt.example.com/";
    process.env.RECEIPT_CONNECT_LOCAL_SERVER_URL = "http://127.0.0.1:8787/";
    process.env.RECEIPT_CONNECT_LOCAL_AUTH_URL = "http://127.0.0.1:3000/";

    expect(resolveReceiptConnectEndpoint()).toMatchObject({
      name: "prod",
      serverUrl: "https://connect.receipt.example.com",
      authUrl: "https://receipt.example.com",
    });
    expect(resolveReceiptConnectEndpoint({ target: "dev" })).toMatchObject({
      name: "dev",
      serverUrl: "https://dev.receipt.example.com",
    });
    expect(resolveReceiptConnectEndpoint({ target: "local" })).toMatchObject({
      name: "local",
      serverUrl: "http://127.0.0.1:8787",
      authUrl: "http://127.0.0.1:3000",
    });
  });

  it("requires config for the production target until the hosted URL is known", () => {
    delete process.env.RECEIPT_CONNECT_PROD_URL;
    delete process.env.RECEIPT_CONNECT_PROD_GATEWAY_URL;
    delete process.env.RECEIPT_CONNECT_URL;
    delete process.env.RECEIPT_APP_URL;
    process.env.RECEIPT_SERVER_URL = "https://receipt-runtime.example.com";

    expect(() => resolveReceiptConnectEndpoint()).toThrow(
      "receipt connect production URL is not configured yet.",
    );
  });

  it("keeps the local target bound to the local connect gateway by default", () => {
    delete process.env.RECEIPT_CONNECT_LOCAL_SERVER_URL;
    delete process.env.RECEIPT_CONNECT_GATEWAY_URL;
    delete process.env.RECEIPT_PROXY_SERVER_URL;
    process.env.RECEIPT_SERVER_URL = "https://receipt-runtime.example.com";

    expect(resolveReceiptConnectEndpoint({ target: "local" })).toMatchObject({
      name: "local",
      serverUrl: "http://127.0.0.1:8787",
    });
  });

  it("writes executable shims for active capabilities", async () => {
    const shimDir = await fs.mkdtemp(path.join(os.tmpdir(), "receipt-shims-"));
    tmpDirs.push(shimDir);

    const shims = await writeReceiptProxyShims({
      shimDir,
      capabilities: ["aws"],
      serverUrl: "http://receipt.example",
      userId: "user-1",
      cliPath: "/repo/packages/receipt-app/src/cli.ts",
    });

    expect(shims).toEqual([path.join(shimDir, "aws")]);
    const body = await fs.readFile(path.join(shimDir, "aws"), "utf-8");
    const stat = await fs.stat(path.join(shimDir, "aws"));
    expect(body).toContain("proxy exec --capability 'aws'");
    expect(body).toContain("RECEIPT_CONNECT_GATEWAY_URL='http://receipt.example'");
    expect(stat.mode & 0o111).not.toBe(0);
  });

  it("keeps the connect process alive after the websocket opens", async () => {
    const script = `
      class MockWebSocket {
        static OPEN = 1;
        readyState = MockWebSocket.OPEN;
        listeners = new Map();
        constructor() {
          setTimeout(() => {
            this.listeners.get("open")?.({});
          }, 0);
        }
        addEventListener(type, listener) {
          this.listeners.set(type, listener);
        }
        send() {}
      }
      globalThis.WebSocket = MockWebSocket;
      const { connectReceiptCommandProxy } = await import("./packages/receipt-app/src/services/receipt-connect-command-proxy.ts");
      void connectReceiptCommandProxy({
        serverUrl: "http://receipt-connect.test",
        userId: "user-1",
        capabilities: {
          aws: { command: "aws", path: "/usr/local/bin/aws", source: "local-cli" },
        },
      });
    `;
    const child = spawn(process.execPath, ["-e", script], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exitPromise = new Promise<boolean>((resolve) => {
      child.once("exit", () => {
        resolve(true);
      });
    });
    const exitedEarly = await Promise.race([
      exitPromise,
      new Promise<boolean>((resolve) => {
        setTimeout(() => {
          resolve(false);
        }, 400);
      }),
    ]);

    if (!exitedEarly) {
      child.kill();
      await exitPromise;
    }

    expect(exitedEarly).toBe(false);
  });
});
