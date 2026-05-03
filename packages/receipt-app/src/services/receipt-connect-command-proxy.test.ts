import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "bun:test";

import {
  createReceiptConnectGateway,
  DEFAULT_RECEIPT_CONNECT_COMMANDS,
  detectReceiptConnectCapabilities,
  writeReceiptProxyShims,
} from "./receipt-connect-command-proxy";

const tmpDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((dir) =>
    fs.rm(dir, { recursive: true, force: true })
  ));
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
    expect(body).toContain("RECEIPT_PROXY_SERVER_URL='http://receipt.example'");
    expect(stat.mode & 0o111).not.toBe(0);
  });
});
