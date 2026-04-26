import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { LocalCodexExecutor, progressFromCodexJsonEvent } from "./codex-executor";

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) =>
    fs.rm(root, { recursive: true, force: true })
  ));
});

const makeTempRoot = async (): Promise<string> => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "receipt-codex-executor-"));
  tempRoots.push(root);
  return root;
};

const writeFakeCodex = async (root: string): Promise<string> => {
  const binPath = path.join(root, "fake-codex.cjs");
  await fs.writeFile(binPath, `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const lastMessagePath = args[args.indexOf("--output-last-message") + 1];
let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { prompt += chunk; });
process.stdin.on("end", () => {
  fs.writeFileSync(lastMessagePath, "completed: " + prompt.trim(), "utf8");
  process.stdout.write("tokens used\\n42\\n");
});
`, "utf-8");
  await fs.chmod(binPath, 0o755);
  return binPath;
};

const writeAuthEchoCodex = async (root: string): Promise<string> => {
  const binPath = path.join(root, "fake-codex-auth.cjs");
  await fs.writeFile(binPath, `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const lastMessagePath = args[args.indexOf("--output-last-message") + 1];
const authPath = path.join(process.env.CODEX_HOME, "auth.json");
const auth = JSON.parse(fs.readFileSync(authPath, "utf8"));
fs.writeFileSync(lastMessagePath, JSON.stringify({
  mode: auth.auth_mode,
  hasApiKey: auth.OPENAI_API_KEY === "sk-test-receipt",
}), "utf8");
`, "utf-8");
  await fs.chmod(binPath, 0o755);
  return binPath;
};

describe("LocalCodexExecutor", () => {
  it("converts Codex JSON item events into progress updates", () => {
    const progress = progressFromCodexJsonEvent({
      type: "item.started",
      item: {
        type: "command_execution",
        command: "bun test",
      },
    }, 123);

    expect(progress).toEqual({
      status: "running",
      summary: "Running command: bun test",
      progressAt: 123,
      eventType: "item.started",
    });
  });

  it("resolves after the child exits and reads the final message artifact", async () => {
    const root = await makeTempRoot();
    const bin = await writeFakeCodex(root);
    const executor = new LocalCodexExecutor({ bin, timeoutMs: 5_000 });

    const result = await executor.run({
      prompt: "finish quickly",
      workspacePath: root,
      promptPath: path.join(root, "prompt.md"),
      lastMessagePath: path.join(root, "last-message.txt"),
      stdoutPath: path.join(root, "stdout.log"),
      stderrPath: path.join(root, "stderr.log"),
      timeoutMs: 5_000,
    });

    expect(result.exitCode).toBe(0);
    expect(result.lastMessage).toBe("completed: finish quickly");
    expect(result.tokensUsed).toBe(42);
  });

  it("materializes OPENAI_API_KEY as Codex auth for isolated runs without a host auth cache", async () => {
    const root = await makeTempRoot();
    const bin = await writeAuthEchoCodex(root);
    const executor = new LocalCodexExecutor({ bin, timeoutMs: 5_000 });

    const result = await executor.run({
      prompt: "check auth",
      workspacePath: root,
      promptPath: path.join(root, "prompt.md"),
      lastMessagePath: path.join(root, "last-message.txt"),
      stdoutPath: path.join(root, "stdout.log"),
      stderrPath: path.join(root, "stderr.log"),
      isolateCodexHome: true,
      env: {
        CODEX_HOME: path.join(root, "missing-host-codex-home"),
        OPENAI_API_KEY: "sk-test-receipt",
      },
      timeoutMs: 5_000,
    });

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.lastMessage ?? "{}")).toEqual({
      mode: "apikey",
      hasApiKey: true,
    });
  });
});
