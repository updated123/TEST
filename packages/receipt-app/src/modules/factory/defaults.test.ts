import { describe, expect, it } from "bun:test";

import {
  DEFAULT_FACTORY_EXECUTION_PATH,
  DEFAULT_FACTORY_OBJECTIVE_POLICY,
  DEFAULT_FACTORY_OBJECTIVE_PROFILE,
  initialFactoryState,
  normalizeFactoryState,
  reduceFactory,
} from "../factory";

describe("Factory execution defaults", () => {
  it("defaults new normalized state to computer execution", () => {
    expect(DEFAULT_FACTORY_EXECUTION_PATH).toBe("computer");
    expect(initialFactoryState.execution.executionPath).toBe("computer");
    expect(normalizeFactoryState({} as never).execution.executionPath).toBe("computer");
  });

  it("forces explicit local execution back to computer", () => {
    expect(normalizeFactoryState({
      execution: {
        executionPath: "local",
      },
    } as never).execution.executionPath).toBe("computer");

    const created = reduceFactory(
      initialFactoryState,
      {
        type: "objective.created",
        objectiveId: "obj-default-computer",
        title: "Default computer smoke",
        prompt: "Exercise the default execution path.",
        channel: "results",
        baseHash: "base",
        sourceWarnings: [],
        objectiveMode: "delivery",
        severity: 1,
        checks: [],
        checksSource: "default",
        profile: DEFAULT_FACTORY_OBJECTIVE_PROFILE,
        policy: DEFAULT_FACTORY_OBJECTIVE_POLICY,
        createdAt: 1,
      },
      1,
    );

    expect(created.execution.executionPath).toBe("computer");
  });
});
