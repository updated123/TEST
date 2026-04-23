import { describe, expect, it } from "bun:test";

import { readSupervisorConfig } from "./chat/supervisor";
import { normalizeFactoryDispatchInput } from "./dispatch";

describe("Factory dispatch input", () => {
  it("ignores execution path because Receipt runtime policy owns backend selection", () => {
    const normalized = normalizeFactoryDispatchInput({
      action: "create",
      prompt: "ship the change",
      executionPath: "local",
    });

    expect(Object.hasOwn(normalized, "executionPath")).toBe(false);
  });

  it("reads supervisor controls without backend selection", () => {
    const config = readSupervisorConfig({
      supervisor: {
        steerAfterMs: 1200,
        executionPath: "computer",
      },
    });

    expect(config.steerAfterMs).toBe(1200);
    expect(Object.hasOwn(config, "executionPath")).toBe(false);
  });
});
