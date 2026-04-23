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
});
