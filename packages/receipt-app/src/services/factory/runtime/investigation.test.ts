import path from "node:path";
import { describe, expect, it } from "bun:test";

import { taskPromptPath } from "./investigation";

describe("investigation task prompt paths", () => {
  it("renders packet paths relative to the workspace", () => {
    const workspacePath = path.join("/tmp", "receipt-workspace", "objective_test");
    const packetPath = path.join(workspacePath, ".receipt", "factory", "task_01.context.md");

    expect(taskPromptPath(workspacePath, packetPath)).toBe(".receipt/factory/task_01.context.md");
  });

  it("keeps paths outside the workspace unchanged", () => {
    const workspacePath = path.join("/tmp", "receipt-workspace", "objective_test");
    const outsidePath = path.join("/tmp", "receipt-controller", "objective.json");

    expect(taskPromptPath(workspacePath, outsidePath)).toBe(outsidePath);
  });
});
