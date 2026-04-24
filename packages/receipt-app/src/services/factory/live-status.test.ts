import { describe, expect, it } from "bun:test";

import type {
  FactoryTaskView,
} from "../factory-types";
import { buildFactoryObjectiveLoadingState } from "./live-status";

type LoadingDetail = Parameters<typeof buildFactoryObjectiveLoadingState>[0]["detail"];

const objectiveDetail = (
  overrides: Partial<LoadingDetail> = {},
): LoadingDetail => ({
  status: "collecting_evidence",
  phase: "collecting_evidence",
  phaseDetail: "collecting_evidence",
  displayState: "Running",
  latestSummary: "Gathering evidence.",
  tasks: [],
  recentReceipts: [],
  ...overrides,
});

const task = (overrides: Partial<FactoryTaskView> = {}): FactoryTaskView => ({
  nodeId: "task_01",
  taskId: "task_01",
  title: "Collect evidence",
  status: "running",
  workerType: "infrastructure",
  taskKind: "planned",
  prompt: "collect evidence",
  dependsOn: [],
  workspaceExists: true,
  workspaceDirty: false,
  ...overrides,
}) as FactoryTaskView;

const jobWithResult = (
  result: Readonly<Record<string, unknown>>,
): FactoryTaskView["job"] => ({
  id: "job_1",
  agentId: "factory-task",
  lane: "collect",
  sessionKey: "objective:obj_1",
  createdAt: Date.now(),
  status: "running",
  payload: {
    kind: "factory.task.run",
    objectiveId: "obj_1",
  },
  attempt: 1,
  maxAttempts: 1,
  commands: [],
  result,
  updatedAt: Date.now(),
});

describe("Factory objective live status", () => {
  it("uses completed objective state instead of retired child task status", () => {
    const loading = buildFactoryObjectiveLoadingState({
      detail: objectiveDetail({
        status: "completed",
        phase: "completed",
        phaseDetail: "completed",
        latestSummary: "Remote Codex started on computer receipt-objective-test.",
        tasks: [
          task({
            status: "running",
            jobStatus: "canceled",
            elapsedMs: 12_000,
          }),
        ],
      }),
      live: {
        activeTasks: [
          task({
            status: "running",
            jobStatus: "canceled",
            elapsedMs: 12_000,
          }),
        ],
        recentJobs: [],
      },
    });

    expect(loading.label).toBe("Completed");
    expect(loading.summary).toBe("Objective finished successfully.");
    expect(loading.detail).toBeUndefined();
  });

  it("prefers typed job progress over stale terminal tails", () => {
    const loading = buildFactoryObjectiveLoadingState({
      detail: objectiveDetail({
        tasks: [
          task({
            stdoutTail: "old stdout tail",
            stderrTail: "old stderr tail",
            job: jobWithResult({
              phase: "agent_running",
              summary: "Codex is running inside the computer.",
              progressAt: Date.now(),
            }),
          }),
        ],
      }),
      live: {
        activeTasks: [
          task({
            stdoutTail: "old stdout tail",
            stderrTail: "old stderr tail",
            job: jobWithResult({
              phase: "agent_running",
              summary: "Codex is running inside the computer.",
              progressAt: Date.now(),
            }),
          }),
        ],
        recentJobs: [],
      },
    });

    expect(loading.summary).toBe("Codex is running inside the computer.");
  });

  it("does not display raw JSON progress summaries", () => {
    const loading = buildFactoryObjectiveLoadingState({
      detail: objectiveDetail({
        tasks: [
          task({
            stdoutTail: "{\"type\":\"item.started\"}",
            job: jobWithResult({
              phase: "computer_workspace",
              summary: "{\"type\":\"item.started\",\"item\":{\"type\":\"command_execution\"}}",
              progressAt: Date.now(),
            }),
          }),
        ],
      }),
      live: {
        activeTasks: [
          task({
            stdoutTail: "{\"type\":\"item.started\"}",
            job: jobWithResult({
              phase: "computer_workspace",
              summary: "{\"type\":\"item.started\",\"item\":{\"type\":\"command_execution\"}}",
              progressAt: Date.now(),
            }),
          }),
        ],
        recentJobs: [],
      },
    });

    expect(loading.summary).toBe("Preparing persistent computer workspace.");
  });
});
