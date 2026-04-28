import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { loadReceiptCliEnv } from "./env";

describe("loadReceiptCliEnv", () => {
  let repoRoot: string;

  beforeEach(async () => {
    repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), "receipt-cli-env-"));
    await fs.mkdir(path.join(repoRoot, "packages", "receipt-app"), { recursive: true });
    await fs.mkdir(path.join(repoRoot, "apps", "start"), { recursive: true });
    await fs.writeFile(path.join(repoRoot, "package.json"), JSON.stringify({ workspaces: [] }));
  });

  afterEach(async () => {
    await fs.rm(repoRoot, { recursive: true, force: true });
  });

  test("loads repo and app env files when the CLI runs from the package directory", async () => {
    await fs.writeFile(path.join(repoRoot, ".env"), "ROOT_ONLY=root\nSHARED=repo\n");
    await fs.writeFile(path.join(repoRoot, ".env.local"), "SHARED=repo-local\n");
    await fs.writeFile(path.join(repoRoot, "apps", "start", ".env"), "APP_ONLY=app\n");
    await fs.writeFile(
      path.join(repoRoot, "apps", "start", ".env.local"),
      "OPENAI_API_KEY=from-app-local\nSHARED=app-local\n",
    );

    const env: NodeJS.ProcessEnv = {};
    const result = loadReceiptCliEnv({
      cwd: path.join(repoRoot, "packages", "receipt-app"),
      moduleDir: path.join(repoRoot, "packages", "receipt-app", "src", "cli"),
      env,
    });

    expect(result.repoRoot).toBe(repoRoot);
    expect(result.loadedFiles).toEqual([
      path.join(repoRoot, ".env"),
      path.join(repoRoot, ".env.local"),
      path.join(repoRoot, "apps", "start", ".env"),
      path.join(repoRoot, "apps", "start", ".env.local"),
    ]);
    expect(env.ROOT_ONLY).toBe("root");
    expect(env.APP_ONLY).toBe("app");
    expect(env.OPENAI_API_KEY).toBe("from-app-local");
    expect(env.SHARED).toBe("app-local");
  });

  test("keeps already-exported shell values above local env files", async () => {
    await fs.writeFile(path.join(repoRoot, ".env"), "OPENAI_API_KEY=from-file\n");
    const env: NodeJS.ProcessEnv = {
      OPENAI_API_KEY: "from-shell",
    };

    loadReceiptCliEnv({
      cwd: path.join(repoRoot, "packages", "receipt-app"),
      moduleDir: path.join(repoRoot, "packages", "receipt-app", "src", "cli"),
      env,
    });

    expect(env.OPENAI_API_KEY).toBe("from-shell");
  });
});
