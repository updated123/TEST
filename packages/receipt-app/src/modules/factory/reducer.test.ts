import { describe, expect, it } from "bun:test";

import {
  initialFactoryState,
  reduceFactory,
  type FactoryCandidateRecord,
  type FactoryEvent,
  type FactoryState,
  type FactoryTaskRecord,
} from "../factory";

const supersededTask: FactoryTaskRecord = {
  nodeId: "task_01",
  dependsOn: [],
  status: "superseded",
  taskId: "task_01",
  taskKind: "planned",
  title: "Superseded task",
  prompt: "Superseded task",
  workerType: "codex",
  baseCommit: "base",
  candidateId: "task_01_candidate_01",
  skillBundlePaths: [],
  contextRefs: [],
  artifactRefs: {},
  createdAt: 1,
  completedAt: 2,
};

const runningCandidate: FactoryCandidateRecord = {
  candidateId: "task_01_candidate_01",
  taskId: "task_01",
  status: "running",
  baseCommit: "base",
  checkResults: [],
  artifactRefs: {},
  createdAt: 1,
  updatedAt: 1,
};

const supersededTaskState: FactoryState = {
  ...initialFactoryState,
  objectiveId: "objective_test",
  title: "Objective",
  prompt: "Objective",
  baseHash: "base",
  workflow: {
    objectiveId: "objective_test",
    status: "active",
    activeTaskIds: [],
    taskIds: ["task_01"],
    tasksById: {
      task_01: supersededTask,
    },
    updatedAt: 2,
  },
  candidates: {
    task_01_candidate_01: runningCandidate,
  },
  candidateOrder: ["task_01_candidate_01"],
};

const staleProduced: FactoryEvent = {
  type: "candidate.produced",
  objectiveId: "objective_test",
  candidateId: "task_01_candidate_01",
  taskId: "task_01",
  headCommit: "head-stale",
  summary: "stale result",
  handoff: "stale result",
  completion: {
    changed: [],
    proof: [],
    remaining: [],
  },
  checkResults: [],
  artifactRefs: {},
  producedAt: 3,
};

const staleReviewed: FactoryEvent = {
  type: "candidate.reviewed",
  objectiveId: "objective_test",
  candidateId: "task_01_candidate_01",
  taskId: "task_01",
  status: "approved",
  summary: "stale approval",
  handoff: "stale approval",
  reviewedAt: 4,
};

describe("Factory reducer stale task results", () => {
  it("does not revive a superseded task when its worker result arrives late", () => {
    const produced = reduceFactory(supersededTaskState, staleProduced, 3);
    const reviewed = reduceFactory(produced, staleReviewed, 4);

    expect(reviewed.workflow.tasksById.task_01?.status).toBe("superseded");
    expect(reviewed.candidates.task_01_candidate_01?.status).toBe("running");
    expect(reviewed.candidates.task_01_candidate_01?.headCommit).toBeUndefined();
  });
});
