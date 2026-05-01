import { describe, expect, it } from "bun:test";

import { AgentCapabilityRegistry } from "../../capabilities";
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

  it("accepts factory.inspect as a status-tool alias", () => {
    const registry = new AgentCapabilityRegistry({
      capabilities: createFactoryChatCapabilities({
        repoRoot: process.cwd(),
        dataDir: process.cwd(),
        profile: {
          handoffTargets: [],
          orchestration: { executionMode: "supervisor" },
        },
        supervisorConfig: {},
      } as never),
    });

    expect(registry.get("factory.inspect")?.id).toBe("factory.status");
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

  it("preserves app chat context when rendering a profile handoff problem", () => {
    const originalProblem = [
      "You are handling a Receipt app chat turn.",
      "Thread: chat_test",
      "",
      "Recent app chat context, oldest to newest:",
      "Assistant: Next step:",
      "- Cost leak check",
      "- Security oddities",
      "- Resilience gaps",
      "",
      "User request:",
      "do all 3 from next step",
    ].join("\n");
    const text = __factoryChatToolsInternals.renderProfileHandoffProblem({
      fromProfileId: "generalist",
      toProfileId: "infrastructure",
      reason: "AWS follow-up work belongs to infrastructure.",
      goal: "do all 3 from next step",
      currentState: "The user selected all three prior next-step checks.",
      doneWhen: "Infrastructure runs the checks and answers with findings.",
      evidence: [],
      blockers: [],
      originalProblem,
    });

    expect(text).toContain("User request:\ndo all 3 from next step");
    expect(text).toContain("Recent app chat context, oldest to newest:");
    expect(text).toContain("Cost leak check");
    expect(text).toContain("Security oddities");
    expect(text).toContain("Resilience gaps");
    expect(text.indexOf("Handoff context:")).toBeLessThan(text.indexOf("Recent app chat context"));
  });
});
