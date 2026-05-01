import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "bun:test";

import {
  applyRemotePatchToLocalWorkspace,
  assertSafeTouchedFiles,
  buildRemotePatchEnvelope,
  buildRemoteWorkspaceMarker,
  parseRemoteWorkspaceMarker,
  remoteWorkspacePathForIdentity,
  remoteWorkspaceMarkerMatches,
  validateRemotePatchEnvelope,
} from "./workspace-reconciliation";

const execFileAsync = promisify(execFile);

const git = async (cwd: string, args: ReadonlyArray<string>): Promise<string> => {
  const { stdout } = await execFileAsync("git", [...args], {
    cwd,
    encoding: "utf-8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
};

const initRepo = async (root: string): Promise<void> => {
  await fs.mkdir(root, { recursive: true });
  await git(root, ["init", "-q"]);
  await git(root, ["config", "user.email", "factory@example.test"]);
  await git(root, ["config", "user.name", "Receipt Factory"]);
  await fs.writeFile(path.join(root, "alpha.txt"), "base\n", "utf-8");
  await git(root, ["add", "alpha.txt"]);
  await git(root, ["commit", "-q", "-m", "base"]);
};

describe("remote workspace reconciliation", () => {
  it("derives a separate safe remote checkout path for each workspace identity", () => {
    const root = "/home/lima/receipt-workspaces/objective_123";

    expect(remoteWorkspacePathForIdentity(root, { workspaceId: "task_01_candidate_02" }))
      .toBe("/home/lima/receipt-workspaces/objective_123/task_01_candidate_02");
    expect(remoteWorkspacePathForIdentity(root, { workspaceId: "../factory/integration" }))
      .toBe("/home/lima/receipt-workspaces/objective_123/factory-integration");
  });

  it("matches workspace markers only for the expected durable workspace identity", () => {
    const marker = buildRemoteWorkspaceMarker({
      workspaceId: "objective_task_candidate",
      objectiveId: "objective",
      taskId: "task",
      candidateId: "candidate",
      baseCommit: "abc123",
      remotePath: "/home/lima/receipt-workspaces/objective_task_candidate",
      initializedAt: 10,
    });

    const parsed = parseRemoteWorkspaceMarker(JSON.stringify(marker));

    expect(remoteWorkspaceMarkerMatches(parsed, {
      workspaceId: "objective_task_candidate",
      objectiveId: "objective",
      taskId: "task",
      candidateId: "candidate",
      baseCommit: "abc123",
      remotePath: "/home/lima/receipt-workspaces/objective_task_candidate",
    })).toBe(true);
    expect(remoteWorkspaceMarkerMatches(parsed, {
      workspaceId: "objective_task_candidate",
      objectiveId: "objective",
      taskId: "task",
      candidateId: "other",
      baseCommit: "abc123",
      remotePath: "/home/lima/receipt-workspaces/objective_task_candidate",
    })).toBe(false);
  });

  it("rejects unsafe patch paths and Receipt operational paths", () => {
    expect(() => assertSafeTouchedFiles(["src/index.ts", "packages/app.ts"])).not.toThrow();
    expect(() => assertSafeTouchedFiles(["../outside.ts"])).toThrow(/unsafe path/);
    expect(() => assertSafeTouchedFiles(["/tmp/outside.ts"])).toThrow(/unsafe path/);
    expect(() => assertSafeTouchedFiles([".receipt/factory/result.json"])).toThrow(/Receipt operational path/);
  });

  it("rejects a patch whose content does not match the envelope hash", () => {
    const envelope = buildRemotePatchEnvelope({
      identity: { workspaceId: "workspace" },
      patch: "original patch",
      touchedFiles: ["src/index.ts"],
      generatedAt: 20,
    });

    expect(() => validateRemotePatchEnvelope(envelope, "tampered patch")).toThrow(/hash mismatch/);
  });

  it("applies a validated binary git patch into the local candidate worktree", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "factory-reconcile-"));
    const remote = path.join(root, "remote");
    const local = path.join(root, "local");
    try {
      await initRepo(remote);
      await initRepo(local);
      await fs.writeFile(path.join(remote, "alpha.txt"), "base\nremote edit\n", "utf-8");
      await fs.writeFile(path.join(remote, "beta.txt"), "new file\n", "utf-8");
      await git(remote, ["add", "-A", "--", "."]);
      const patch = await git(remote, ["diff", "--binary", "--cached", "HEAD", "--", "."]);
      const touchedFiles = (await git(remote, ["diff", "--name-only", "--cached", "HEAD", "--", "."]))
        .split(/\r?\n/);
      const envelope = buildRemotePatchEnvelope({
        identity: {
          workspaceId: "workspace",
          objectiveId: "objective",
          taskId: "task",
          candidateId: "candidate",
          baseCommit: (await git(local, ["rev-parse", "HEAD"])).trim(),
        },
        patch,
        touchedFiles,
        generatedAt: 20,
      });

      await applyRemotePatchToLocalWorkspace({
        localWorkspacePath: local,
        envelope,
        patch,
      });

      expect(await fs.readFile(path.join(local, "alpha.txt"), "utf-8")).toBe("base\nremote edit\n");
      expect(await fs.readFile(path.join(local, "beta.txt"), "utf-8")).toBe("new file\n");
      expect(await fs.readFile(path.join(local, ".receipt", "factory", "remote-patch-envelope.json"), "utf-8"))
        .toContain("\"patchKind\": \"git-diff-binary\"");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
