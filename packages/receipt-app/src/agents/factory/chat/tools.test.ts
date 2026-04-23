import { describe, expect, it } from "bun:test";

import { __factoryChatToolsInternals } from "./tools";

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
