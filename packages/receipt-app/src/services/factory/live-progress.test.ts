import { describe, expect, it } from "bun:test";

import {
  factoryProgressFromCodexUpdate,
  normalizeFactoryLiveProgressUpdate,
  summarizeFactoryLiveProgressPayload,
} from "./live-progress";

describe("Factory live progress protocol", () => {
  it("maps stable events and phases to readable summaries", () => {
    expect(summarizeFactoryLiveProgressPayload({
      phase: "agent_running",
      eventType: "computer.codex.start",
    })).toBe("Codex is running inside the computer.");
    expect(summarizeFactoryLiveProgressPayload({
      phase: "computer_workspace",
    })).toBe("Preparing persistent computer workspace.");
    expect(summarizeFactoryLiveProgressPayload({
      phase: "reconciling_patch",
    })).toBe("Applying remote changes locally.");
  });

  it("truncates long summaries before they reach job progress", () => {
    const progress = normalizeFactoryLiveProgressUpdate({
      phase: "agent_running",
      eventType: "computer.codex.running",
      summary: "x".repeat(240),
    });

    expect((progress.summary ?? "").length).toBe(180);
    expect(progress.summary?.endsWith("...")).toBe(true);
  });

  it("suppresses raw JSON payloads with a phase-safe fallback", () => {
    const progress = normalizeFactoryLiveProgressUpdate({
      phase: "collecting_artifacts",
      eventType: "computer.artifacts.collect",
      summary: "{\"type\":\"item.started\",\"item\":{\"type\":\"command_execution\"}}",
    });

    expect(progress.summary).toBe("Collecting task artifacts.");
  });

  it("wraps Codex progress in the Factory live progress shape", () => {
    const progress = factoryProgressFromCodexUpdate({
      status: "running",
      eventType: "item.started",
      summary: "Running command: bun test",
      progressAt: 123,
    }, {
      workspaceId: "receipt-objective-1",
      candidateId: "cand_1",
      commandCount: 2,
    });

    expect(progress.phase).toBe("agent_running");
    expect(progress.eventType).toBe("item.started");
    expect(progress.workspaceId).toBe("receipt-objective-1");
    expect(progress.candidateId).toBe("cand_1");
    expect(progress.commandCount).toBe(2);
  });
});
