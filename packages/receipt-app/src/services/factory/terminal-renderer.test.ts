import { describe, expect, it } from "bun:test";

import { createFactoryTerminalRenderer } from "./terminal-renderer";

describe("createFactoryTerminalRenderer", () => {
  it("sends organization and simple diagram guidance to the LLM prompt", async () => {
    let capturedSystem = "";

    const renderer = createFactoryTerminalRenderer({
      llmText: async ({ system }) => {
        capturedSystem = system ?? "";
        return "Rendered answer.";
      },
    });

    const rendered = await renderer({
      objectiveId: "objective_test",
      title: "Deploy current repo on AWS with SST",
      prompt: "Create a detailed AWS deployment plan using SST and explain the topology.",
      objectiveMode: "delivery",
      status: "completed",
      summary: "Deployment plan is ready.",
      sourceUpdatedAt: Date.now(),
      profile: {
        id: "software",
        label: "Software",
        promptBody: "Prefer precise implementation guidance.",
        soulBody: "Be practical and direct.",
      },
      artifacts: [],
      fallbackBody: "Summary\nDeployment plan is ready.",
    });

    expect(rendered).toBe("Rendered answer.");
    expect(capturedSystem).toContain("Preferred structure:");
    expect(capturedSystem).toContain("What changed");
    expect(capturedSystem).toContain("Formatting rules:");
    expect(capturedSystem).toContain("Diagram rules:");
    expect(capturedSystem).toContain("You may include at most one simple Mermaid diagram");
    expect(capturedSystem).toContain("Keep diagrams small: about 4-8 nodes or steps.");
  });
});
