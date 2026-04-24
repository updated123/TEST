import path from "node:path";
import { describe, expect, it } from "bun:test";

import { repoKeyForRoot, resolveFactoryChatProfile } from "./factory-chat-profiles";

describe("Factory chat profiles", () => {
  it("loads infrastructure as an AWS-backed profile with AWS skills", async () => {
    const repoRoot = process.cwd();
    const resolved = await resolveFactoryChatProfile({
      repoRoot,
      profileRoot: path.join(repoRoot, "profiles"),
      requestedId: "infrastructure",
    });

    expect(resolved.cloudProvider).toBe("aws");
    expect(resolved.skills).toContain("skills/factory-helper-runtime/SKILL.md");
    expect(resolved.skills).toContain("skills/factory-aws-cli-cookbook/SKILL.md");
    expect(resolved.skills).toContain("skills/factory-infrastructure-aws/SKILL.md");
  });

  it("loads the operator profile as a hands-on Lima-compatible workspace profile", async () => {
    const repoRoot = process.cwd();
    const resolved = await resolveFactoryChatProfile({
      repoRoot,
      profileRoot: path.join(repoRoot, "profiles"),
      requestedId: "operator",
    });

    expect(resolved.root.id).toBe("operator");
    expect(resolved.root.label).toBe("Workspace Operator");
    expect(resolved.skills).toContain("skills/factory-workspace-operator/SKILL.md");
    expect(resolved.actionPolicy.allowedCreateModes).toContain("delivery");
    expect(resolved.actionPolicy.allowedCreateModes).toContain("investigation");
    expect(resolved.root.defaultTaskExecutionMode).toBe("worktree");
  });

  it("infers the software profile for repo/code investigation work", async () => {
    const repoRoot = process.cwd();
    const resolved = await resolveFactoryChatProfile({
      repoRoot,
      profileRoot: path.join(repoRoot, "profiles"),
      problem: "In /Users/kishore/comfy-api, enumerate authentication routes and return a table with method, path, handler, middleware, and totals.",
      allowDefaultOverride: true,
    });

    expect(resolved.root.id).toBe("software");
    expect(resolved.selectionReason).toBe("inferred");
    expect(resolved.actionPolicy.allowedCreateModes).toContain("investigation");
  });

  it("keeps the generalist profile for planning/status questions", async () => {
    const repoRoot = process.cwd();
    const resolved = await resolveFactoryChatProfile({
      repoRoot,
      profileRoot: path.join(repoRoot, "profiles"),
      problem: "How should I think about improving this agent over time?",
      allowDefaultOverride: true,
    });

    expect(resolved.root.id).toBe("generalist");
    expect(resolved.selectionReason).toBe("default");
  });

  it("isolates external repos from the configured Receipt repo key", () => {
    const previousRepoKey = process.env.RECEIPT_REPO_KEY;
    const previousRepoRoot = process.env.RECEIPT_REPO_ROOT;
    process.env.RECEIPT_REPO_KEY = "receiptfactory";
    process.env.RECEIPT_REPO_ROOT = process.cwd();

    try {
      expect(repoKeyForRoot(process.cwd())).toBe("receiptfactory");
      expect(repoKeyForRoot("/Users/kishore/comfy-api")).not.toBe("receiptfactory");
    } finally {
      if (previousRepoKey === undefined) {
        delete process.env.RECEIPT_REPO_KEY;
      } else {
        process.env.RECEIPT_REPO_KEY = previousRepoKey;
      }
      if (previousRepoRoot === undefined) {
        delete process.env.RECEIPT_REPO_ROOT;
      } else {
        process.env.RECEIPT_REPO_ROOT = previousRepoRoot;
      }
    }
  });
});
