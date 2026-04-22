import { expect, test } from "bun:test";

import { normalizeFactoryState } from "../../src/modules/factory";
import { FactoryComputerExecutionUnavailableError } from "../../src/services/factory/computer";
import {
  createLocalExecutionBackend,
  resolveFactoryExecutionBackend,
} from "../../src/services/factory/execution-backend";

test("factory execution backend: local path delegates codex and checks through the local backend", async () => {
  const calls: string[] = [];
  const local = createLocalExecutionBackend({
    runCodex: async (input) => {
      calls.push(`codex:${input.workspacePath}`);
      return {
        exitCode: 0,
        signal: null,
        stdout: "",
        stderr: "",
      };
    },
    runChecks: async (commands, workspacePath) => {
      calls.push(`checks:${workspacePath}:${commands.join(",")}`);
      return [{
        command: commands[0] ?? "",
        ok: true,
        exitCode: 0,
        stdout: "ok",
        stderr: "",
        startedAt: 1,
        finishedAt: 2,
      }];
    },
  });
  const backend = resolveFactoryExecutionBackend({
    executionPath: "local",
    local,
  });

  const taskResult = await backend.runTaskCodex({
    prompt: "hello",
    workspacePath: "/tmp/ws",
    promptPath: "/tmp/prompt.md",
    lastMessagePath: "/tmp/last.md",
    stdoutPath: "/tmp/stdout.log",
    stderrPath: "/tmp/stderr.log",
  });
  const checkResult = await backend.runChecks({
    commands: ["bun test"],
    workspacePath: "/tmp/ws",
  });

  expect(taskResult.exitCode).toBe(0);
  expect(checkResult[0]?.ok).toBe(true);
  expect(calls).toEqual([
    "codex:/tmp/ws",
    "checks:/tmp/ws:bun test",
  ]);
});

test("factory execution backend: computer path rejects explicitly instead of falling back", async () => {
  const previous = process.env.RECEIPT_LIMACTL_BIN;
  process.env.RECEIPT_LIMACTL_BIN = "/definitely/missing/limactl";
  try {
    const backend = resolveFactoryExecutionBackend({
      executionPath: "computer",
      local: createLocalExecutionBackend({
        runCodex: async () => ({ exitCode: 0, signal: null, stdout: "", stderr: "" }),
        runChecks: async () => [],
      }),
    });

    await expect(backend.runTaskCodex({
      prompt: "hello",
      workspacePath: "/tmp/ws",
      promptPath: "/tmp/prompt.md",
      lastMessagePath: "/tmp/last.md",
      stdoutPath: "/tmp/stdout.log",
      stderrPath: "/tmp/stderr.log",
    })).rejects.toBeInstanceOf(FactoryComputerExecutionUnavailableError);
    await expect(backend.runChecks({
      commands: ["bun test"],
      workspacePath: "/tmp/ws",
    })).rejects.toBeInstanceOf(FactoryComputerExecutionUnavailableError);
  } finally {
    if (previous === undefined) delete process.env.RECEIPT_LIMACTL_BIN;
    else process.env.RECEIPT_LIMACTL_BIN = previous;
  }
});

test("factory execution backend: normalization migrates legacy slicer computer state into the generic computer model", () => {
  const state = normalizeFactoryState({
    objectiveId: "objective_01",
    title: "Legacy computer migration",
    prompt: "Migrate legacy execution state",
    channel: "results",
    baseHash: "abc123",
    sourceWarnings: [],
    objectiveMode: "delivery",
    severity: 1,
    checks: [],
    checksSource: "default",
    profile: {
      rootProfileId: "generalist",
      rootProfileLabel: "Generalist",
      resolvedProfileHash: "",
      promptHash: "",
      promptPath: "profiles/generalist/PROFILE.md",
      selectedSkills: [],
      actionPolicy: {
        allowedDispatchActions: ["create"],
        allowedCreateModes: ["delivery"],
      },
      objectivePolicy: {
        allowedWorkerTypes: ["codex"],
        defaultWorkerType: "codex",
        defaultTaskExecutionMode: "worktree",
        defaultValidationMode: "repo_profile",
        defaultObjectiveMode: "delivery",
        defaultSeverity: 1,
        maxParallelChildren: 1,
        allowObjectiveCreation: true,
      },
    },
    policy: {
      concurrency: { maxActiveTasks: 1 },
      budgets: { maxTaskRuns: 1, maxCandidatePassesPerTask: 1, maxObjectiveMinutes: 60 },
      throttles: { maxDispatchesPerReact: 1 },
      promotion: { autoPromote: false },
    },
    status: "planning",
    createdAt: 1,
    updatedAt: 1,
    taskRunsUsed: 0,
    candidatePassesByTask: {},
    consecutiveFailuresByTask: {},
    candidates: {},
    candidateOrder: [],
    workflow: {
      objectiveId: "objective_01",
      status: "active",
      activeTaskIds: [],
      taskIds: [],
      tasksById: {},
      updatedAt: 1,
    },
    integration: {
      status: "idle",
      queuedCandidateIds: [],
      validationResults: [],
      updatedAt: 1,
    },
    execution: {
      executionPath: "computer",
      computerProvider: "slicer",
      snapshot: {
        packetProjectionHash: "packet-hash",
        workspaceSyncMarker: "sync-marker",
      },
      lease: {
        provider: "slicer",
        leaseId: "legacy-slicer-01",
        machineId: "legacy-machine",
        remoteWorkspaceRoot: "/remote/workspace",
        acquiredAt: 123,
      },
    },
    scheduler: {},
    investigation: {
      reports: {},
      reportOrder: [],
    },
  } as never);

  expect(state.execution.executionPath).toBe("computer");
  expect(state.execution.lease?.computerId).toBe("legacy-slicer-01");
  expect(state.execution.lease?.machineId).toBe("legacy-machine");
  expect(state.execution.snapshot?.packetProjectionHash).toBe("packet-hash");
});
