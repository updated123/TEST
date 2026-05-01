import { describe, expect, it } from "bun:test";

import type { FactoryObjectiveDetail } from "../../../services/factory-types";
import {
  formatFactoryObjectiveBudgetAnswer,
  formatFactoryObjectiveStatusAnswer,
  isFactoryObjectiveStatusQuestion,
} from "./status-answer";

const objective = (overrides: Record<string, unknown> = {}): FactoryObjectiveDetail => ({
  objectiveId: "objective_test",
  title: "Read-only audit",
  status: "collecting_evidence",
  phase: "collecting_evidence",
  objectiveMode: "investigation",
  severity: "medium",
  executionPath: "computer",
  scheduler: { slotState: "leased" },
  updatedAt: 1,
  activeTaskCount: 1,
  readyTaskCount: 0,
  taskCount: 1,
  integrationStatus: "idle",
  profile: { id: "infra", label: "Infrastructure" },
  prompt: "audit",
  channel: "chat",
  baseHash: "base",
  checks: [],
  policy: {
    maxCandidates: 1,
    minReviewers: 0,
    requiredChecks: [],
    allowAutoPromote: false,
    requireHumanApproval: false,
  },
  contextSources: {
    repoSharedMemoryScope: "repo",
    objectiveMemoryScope: "objective",
    integrationMemoryScope: "integration",
    profileSkillRefs: [],
    repoSkillPaths: [],
    sharedArtifactRefs: [],
  },
  budgetState: {
    maxAttempts: 1,
    attemptsUsed: 0,
    maxCandidates: 1,
    candidatesCreated: 0,
    maxReviewCycles: 1,
    reviewCyclesUsed: 0,
  },
  createdAt: 1,
  investigation: {
    reports: [],
    finalReport: {
      status: "answered",
      conclusion: "",
      evidence: [],
      disagreements: [],
      scriptsRun: [],
      nextSteps: [],
    },
  },
  tasks: [],
  candidates: [],
  integration: {
    status: "idle",
    attempts: [],
  },
  execution: {
    executionPath: "computer",
  },
  recentReceipts: [],
  evidenceCards: [],
  activity: [],
  ...overrides,
} as unknown as FactoryObjectiveDetail);

describe("factory objective status answers", () => {
  it("detects bound-objective status questions", () => {
    expect(isFactoryObjectiveStatusQuestion("is it still running?")).toBe(true);
    expect(isFactoryObjectiveStatusQuestion("did it finish")).toBe(true);
    expect(isFactoryObjectiveStatusQuestion("what is the latest state")).toBe(true);
  });

  it("does not intercept new work requests", () => {
    expect(isFactoryObjectiveStatusQuestion("rerun the audit with more regions")).toBe(false);
    expect(isFactoryObjectiveStatusQuestion("fix this issue in the UI")).toBe(false);
  });

  it("formats active objective progress from projection state", () => {
    const answer = formatFactoryObjectiveStatusAnswer(objective({
      latestSummary: "Worker is collecting AWS evidence.",
    }));

    expect(answer.text).toContain("still collecting_evidence");
    expect(answer.text).toContain("Worker is collecting AWS evidence.");
    expect(answer.note).toBe("objective_test still collecting_evidence");
  });

  it("formats completed objective output from the final handoff", () => {
    const answer = formatFactoryObjectiveStatusAnswer(objective({
      status: "completed",
      phase: "completed",
      latestHandoff: {
        status: "completed",
        summary: "Audit complete.",
        renderedBody: "Final objective report.",
        handoffKey: "final",
        sourceUpdatedAt: 1,
      },
    }));

    expect(answer.text).toContain("completed");
    expect(answer.text).toContain("Final objective report.");
    expect(answer.note).toBe("objective_test completed");
  });

  it("formats blocked objectives as terminal budget handoffs instead of live polling", () => {
    const answer = formatFactoryObjectiveBudgetAnswer(objective({
      status: "blocked",
      phase: "blocked",
      blockedReason: "Integration branch had no repository file changes.",
    }), "investigate this one");

    expect(answer.text).toContain("is blocked");
    expect(answer.text).toContain("Integration branch had no repository file changes.");
    expect(answer.text).toContain("React to the objective");
    expect(answer.note).toBe("objective_test blocked");
  });
});
