import { describe, expect, it } from "bun:test";

import { initial, reduce } from "./agent";
import { buildAgentRunResult } from "../agents/agent.result";

describe("agent profile handoff", () => {
  it("marks profile handoff jobs as continuations", () => {
    const state = reduce(initial, {
      type: "profile.handoff",
      runId: "run-parent",
      fromProfileId: "generalist",
      toProfileId: "infrastructure",
      reason: "Infrastructure expertise is needed",
      goal: "Audit infrastructure",
      currentState: "Initial request received",
      doneWhen: "Findings are reported",
      nextRunId: "run-infra",
      nextJobId: "job-infra",
      targetStream: "agents/factory/repo/infrastructure/sessions/thread-1",
      chatId: "thread-1",
    }, 1);

    expect(state.profile?.handoffTarget).toBe("infrastructure");
    expect(state.continuation?.nextRunId).toBe("run-infra");
    expect(state.continuation?.nextJobId).toBe("job-infra");

    const result = buildAgentRunResult({
      runId: "run-parent",
      stream: "agents/factory/repo/generalist/sessions/thread-1",
      runStream: "agents/factory/repo/generalist/sessions/thread-1/runs/run-parent",
      state,
    });

    expect(result.followUpRunId).toBe("run-infra");
    expect(result.followUpJobId).toBe("job-infra");
  });
});
