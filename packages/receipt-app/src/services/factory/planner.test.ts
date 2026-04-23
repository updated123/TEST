import { describe, expect, it } from "bun:test";

import {
  DEFAULT_FACTORY_OBJECTIVE_POLICY,
  DEFAULT_FACTORY_OBJECTIVE_PROFILE,
  initialFactoryState,
  type FactoryCandidateRecord,
  type FactoryIntegrationStatus,
  type FactoryState,
  type FactoryTaskRecord,
  type FactoryTaskStatus,
} from "../../modules/factory";

import type { FactoryObjectivePlannerFacts } from "./effects";
import { planObjectiveReact } from "./planner";

const baseFacts: FactoryObjectivePlannerFacts = {
  taskReworkBlocks: [],
  monitorRecommendations: [],
  dispatchCapacity: 10,
  hasInvestigationReports: false,
};

const task = (taskId: string, status: FactoryTaskStatus): FactoryTaskRecord => ({
  nodeId: taskId,
  dependsOn: [],
  status,
  taskId,
  taskKind: "planned",
  title: taskId,
  prompt: taskId,
  workerType: "codex",
  baseCommit: "base",
  skillBundlePaths: [],
  contextRefs: [],
  artifactRefs: {},
  createdAt: 1,
  completedAt: status === "approved" || status === "integrated" || status === "superseded" ? 2 : undefined,
});

const candidate = (
  candidateId: string,
  taskId: string,
  status: FactoryCandidateRecord["status"],
  opts: Pick<FactoryCandidateRecord, "integrationDisposition"> = {},
): FactoryCandidateRecord => ({
  candidateId,
  taskId,
  status,
  ...opts,
  baseCommit: "base",
  headCommit: `head-${candidateId}`,
  summary: candidateId,
  handoff: candidateId,
  checkResults: [],
  artifactRefs: {},
  createdAt: 1,
  updatedAt: 2,
  approvedAt: status === "approved" || status === "integrated" ? 2 : undefined,
  integratedAt: status === "integrated" ? 3 : undefined,
});

const stateWithValidatedIntegration = (
  integrationStatus: Extract<FactoryIntegrationStatus, "validated" | "ready_to_promote"> = "validated",
): FactoryState => {
  const tasks = {
    task_01: task("task_01", "superseded"),
    task_02: task("task_02", "integrated"),
    task_03: task("task_03", "approved"),
    task_04: task("task_04", "approved"),
  };
  const candidates = {
    task_02_candidate_01: candidate("task_02_candidate_01", "task_02", "integrated"),
    task_03_candidate_01: candidate("task_03_candidate_01", "task_03", "approved"),
    task_04_candidate_01: candidate("task_04_candidate_01", "task_04", "approved"),
  };

  return {
    ...initialFactoryState,
    objectiveId: "objective_test",
    title: "Test objective",
    prompt: "Test objective",
    channel: "results",
    baseHash: "base",
    objectiveMode: "delivery",
    severity: 1,
    checks: ["bun run build"],
    checksSource: "default",
    profile: DEFAULT_FACTORY_OBJECTIVE_PROFILE,
    policy: DEFAULT_FACTORY_OBJECTIVE_POLICY,
    status: integrationStatus === "ready_to_promote" ? "promoting" : "integrating",
    createdAt: 1,
    updatedAt: 10,
    candidates,
    candidateOrder: Object.keys(candidates),
    workflow: {
      objectiveId: "objective_test",
      status: "active",
      activeTaskIds: [],
      taskIds: Object.keys(tasks),
      tasksById: tasks,
      updatedAt: 10,
    },
    integration: {
      status: integrationStatus,
      queuedCandidateIds: ["task_02_candidate_01"],
      activeCandidateId: "task_02_candidate_01",
      headCommit: "head-task_02_candidate_01",
      validationResults: [],
      lastSummary: "Integration checks passed.",
      updatedAt: 10,
    },
  };
};

describe("Factory objective planner", () => {
  it("queues approved follow-up candidates after an earlier candidate validates", () => {
    const effects = planObjectiveReact({
      state: stateWithValidatedIntegration(),
      facts: baseFacts,
    });

    expect(effects).toContainEqual({
      type: "integration.queue",
      candidateId: "task_03_candidate_01",
      taskId: "task_03",
    });
  });

  it("queues approved follow-up candidates before auto-promoting a ready integration", () => {
    const effects = planObjectiveReact({
      state: stateWithValidatedIntegration("ready_to_promote"),
      facts: baseFacts,
    });

    expect(effects).toContainEqual({
      type: "integration.queue",
      candidateId: "task_03_candidate_01",
      taskId: "task_03",
    });
    expect(effects).not.toContainEqual({
      type: "integration.promote",
      candidateId: "task_02_candidate_01",
    });
  });

  it("marks validated integration ready to promote once approved follow-ups are no-op terminal", () => {
    const state = stateWithValidatedIntegration();
    const effects = planObjectiveReact({
      state: {
        ...state,
        candidates: {
          ...state.candidates,
          task_03_candidate_01: {
            ...state.candidates.task_03_candidate_01!,
            integrationDisposition: "noop",
          },
          task_04_candidate_01: {
            ...state.candidates.task_04_candidate_01!,
            integrationDisposition: "noop",
          },
        },
      },
      facts: baseFacts,
    });

    expect(effects).toContainEqual({
      type: "integration.ready_to_promote",
      candidateId: "task_02_candidate_01",
      headCommit: "head-task_02_candidate_01",
      summary: "Integration checks passed.",
    });
  });
});
