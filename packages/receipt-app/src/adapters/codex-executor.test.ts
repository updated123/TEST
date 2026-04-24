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
});
