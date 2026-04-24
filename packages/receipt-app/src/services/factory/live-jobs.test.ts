import { describe, expect, it } from "bun:test";

import type { QueueJob } from "../../adapters/sqlite-queue";
import { displayLiveJobStatus, LIVE_JOB_STALE_AFTER_MS } from "./live-jobs";

const job = (
  result: Record<string, unknown>,
  now: number,
): QueueJob => ({
  id: "job_1",
  agentId: "factory-task",
  lane: "collect",
  payload: {
    kind: "factory.task.run",
    objectiveId: "obj_1",
  },
  status: "running",
  attempt: 1,
  maxAttempts: 1,
  createdAt: now - 120_000,
  updatedAt: now - 120_000,
  result,
  commands: [],
});

describe("Factory live job status", () => {
  it("uses fresh progressAt as the liveness timestamp", () => {
    const now = 1_000_000;

    expect(displayLiveJobStatus(job({
      progressAt: now - 1_000,
      summary: "Codex is running inside the computer.",
    }, now), now)).toBe("running");
  });

  it("marks a running execution job stalled when progressAt is stale", () => {
    const now = 1_000_000;

    expect(displayLiveJobStatus(job({
      progressAt: now - LIVE_JOB_STALE_AFTER_MS - 1,
      summary: "Codex is running inside the computer.",
    }, now), now)).toBe("stalled");
  });
});
