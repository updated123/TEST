import { describe, expect, it } from "bun:test";

import { __factoryChatToolsInternals, createFactoryChatCapabilities } from "./tools";

describe("Factory chat tool availability", () => {
  it("disables direct sidecar tools in computer execution mode", () => {
    expect(__factoryChatToolsInternals.directSidecarToolsAvailable({
      supervisorConfig: {},
    } as never)).toBe(false);
  });

  it("keeps direct sidecar tools unavailable without explicit supervisor config", () => {
    expect(__factoryChatToolsInternals.directSidecarToolsAvailable({
      supervisorConfig: {},
    } as never)).toBe(false);
  });

  it("exposes objective intervention for supervisor chat", () => {
    const capabilities = createFactoryChatCapabilities({
      repoRoot: process.cwd(),
      dataDir: process.cwd(),
      profile: {
        handoffTargets: [],
        orchestration: { executionMode: "supervisor" },
      },
      supervisorConfig: {},
    } as never);

    expect(capabilities.some((capability) => capability.id === "factory.intervene")).toBe(true);
  });
});

describe("Factory chat objective intervention", () => {
  it("normalizes follow-up aliases", () => {
    expect(__factoryChatToolsInternals.normalizeFactoryInterventionAction("follow-up")).toBe("follow_up");
    expect(__factoryChatToolsInternals.normalizeFactoryInterventionAction("followup")).toBe("follow_up");
  });

  it("resolves the active objective job when no explicit job is provided", async () => {
    const runningJob = { id: "job_running", status: "running" };
    const queuedJob = { id: "job_queued", status: "queued" };
    const selected = await __factoryChatToolsInternals.resolveObjectiveInterventionJob({
      factoryService: {
        getObjectiveDebug: async () => ({
          activeJobs: [runningJob, queuedJob],
        }),
      },
    } as never, "objective_test");

    expect(selected?.id).toBe("job_running");
  });
});

describe("Factory chat objective profile selection", () => {
  it("routes external software repo investigations to software by default", async () => {
    const repoRoot = process.cwd();
    const generalist = await import("../../../services/factory-chat-profiles").then((mod) =>
      mod.resolveFactoryChatProfile({
        repoRoot: "/Users/kishore/comfy-api",
        profileRoot: `${repoRoot}/profiles`,
        requestedId: "generalist",
      }));

    const selected = await __factoryChatToolsInternals.resolveObjectiveCreateProfile({
      repoRoot: "/Users/kishore/comfy-api",
      profileRoot: `${repoRoot}/profiles`,
      profile: generalist,
    } as never, "Investigate authentication routes and handlers in this Go API repo");

    expect(selected.root.id).toBe("software");
  });

  it("keeps generalist for non-software prompts", async () => {
    const repoRoot = process.cwd();
    const generalist = await import("../../../services/factory-chat-profiles").then((mod) =>
      mod.resolveFactoryChatProfile({
        repoRoot: "/Users/kishore/comfy-api",
        profileRoot: `${repoRoot}/profiles`,
        requestedId: "generalist",
      }));

    const selected = await __factoryChatToolsInternals.resolveObjectiveCreateProfile({
      repoRoot: "/Users/kishore/comfy-api",
      profileRoot: `${repoRoot}/profiles`,
      profile: generalist,
    } as never, "Summarize the latest project management notes");

    expect(selected.root.id).toBe("generalist");
  });
});

describe("Factory chat tool finalization", () => {
  it("renders a terminal chat note after objective dispatch", () => {
    const text = __factoryChatToolsInternals.renderFactoryDispatchFinalText({
      objectiveId: "objective_test",
      title: "Deep read-only audit",
      status: "planning",
      phase: "planning",
      summary: "Controller is reconciling the objective handoff before the next pass.",
      link: "/factory?objective=objective_test",
    });

    expect(text).toContain("Tracking Factory objective `objective_test`");
    expect(text).not.toContain("not another chat polling loop");
    expect(text).not.toContain("Receipt objective projection");
  });

  it("renders a terminal chat note after profile handoff", () => {
    const text = __factoryChatToolsInternals.renderProfileHandoffFinalText({
      targetProfileId: "infrastructure",
      nextJobId: "job_test",
      objectiveId: "objective_test",
      goal: "Audit infrastructure",
    });

    expect(text).toContain("Handed this to infrastructure.");
    expect(text).toContain("Goal: Audit infrastructure");
    expect(text).toContain("`job_test`");
    expect(text).toContain("`objective_test`");
  });
});
