import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

const doctorCalls: Array<{
  readonly dataDir: string;
  readonly repoRoot: string;
  readonly requestedId?: string;
}> = [];

mock.module("../config", () => ({
  detectGitRoot: async () => undefined,
  isInteractiveTerminal: () => false,
  loadFactoryConfig: async () => ({}),
  writeFactoryConfig: async () => {},
  resolveFactoryRuntimeConfig: async (cwd: string, repoRootOverride?: string) => ({
    configPath: path.join(repoRootOverride ?? cwd, ".receipt", "config.json"),
    repoRoot: repoRootOverride ?? cwd,
    dataDir: path.join(repoRootOverride ?? cwd, ".receipt", "data"),
    codexBin: "codex",
    repoSlotConcurrency: 1,
    defaultChecks: [],
    defaultPolicy: {},
    schedules: [],
  }),
}));

mock.module("../doctor", () => ({
  readFactoryDoctorReport: async (
    dataDir: string,
    repoRoot: string,
    requestedId?: string,
  ) => {
    doctorCalls.push({ dataDir, repoRoot, requestedId });
    return {
      kind: "factory.doctor",
      evidence: {
        requestedId,
        resolved: { id: requestedId, type: "objective" },
        links: { objectiveId: requestedId },
        summary: {},
      },
      review: {
        verdict: "accept",
        confidence: "high",
      },
      artifactRefs: {},
    };
  },
  renderFactoryDoctorText: (report: {
    readonly evidence: { readonly requestedId?: string };
  }) => `doctor target=${report.evidence.requestedId ?? "none"}`,
}));

describe("factory doctor CLI", () => {
  let tmpDir: string;

  beforeEach(async () => {
    doctorCalls.length = 0;
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "receipt-doctor-cli-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  test("forwards objective ids into doctor target resolution", async () => {
    const { handleFactoryCommand } = await import("./index");
    const outputFile = path.join(tmpDir, "objective-doctor.txt");

    await handleFactoryCommand(
      tmpDir,
      ["doctor", "objective_moc07bs6_ovbmts"],
      { "repo-root": tmpDir, "data-dir": path.join(tmpDir, "data"), "output-file": outputFile },
    );

    expect(doctorCalls).toEqual([
      {
        dataDir: path.join(tmpDir, "data"),
        repoRoot: tmpDir,
        requestedId: "objective_moc07bs6_ovbmts",
      },
    ]);
    await expect(fs.readFile(outputFile, "utf-8")).resolves.toContain(
      "doctor target=objective_moc07bs6_ovbmts",
    );
  });

  test("forwards job ids into doctor target resolution", async () => {
    const { handleFactoryCommand } = await import("./index");
    const outputFile = path.join(tmpDir, "job-doctor.txt");

    await handleFactoryCommand(
      tmpDir,
      ["doctor", "job_01hxy0"],
      { "repo-root": tmpDir, "data-dir": path.join(tmpDir, "data"), "output-file": outputFile },
    );

    expect(doctorCalls).toEqual([
      {
        dataDir: path.join(tmpDir, "data"),
        repoRoot: tmpDir,
        requestedId: "job_01hxy0",
      },
    ]);
    await expect(fs.readFile(outputFile, "utf-8")).resolves.toContain(
      "doctor target=job_01hxy0",
    );
  });
});
