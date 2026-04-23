import path from "node:path";
import { describe, expect, it } from "bun:test";

import { resolveFactoryChatProfile } from "./factory-chat-profiles";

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
});
