import { describe, expect, it } from "bun:test";

import { inferInvestigationAnswerShapeHints } from "./task-prompt";

describe("investigation answer shape hints", () => {
  it("detects table and totals requirements generically", () => {
    const hints = inferInvestigationAnswerShapeHints({
      objectivePrompt: "Create a chart of authentication routes with method, path, handler, and totals.",
      taskPrompt: "Inspect the repo and return the answer.",
      acceptanceCriteria: ["Include a table with columns and totals."],
      proofExpectation: "Show scripts run.",
    });

    expect(hints.some((hint) => hint.includes("compact Markdown table"))).toBe(true);
    expect(hints.some((hint) => hint.includes("scriptsRun"))).toBe(true);
  });

  it("detects ranked audit deliverables without domain-specific words", () => {
    const hints = inferInvestigationAnswerShapeHints({
      objectivePrompt: "Audit the deployment and list top 10 reliability improvements.",
      taskPrompt: "Read-only investigation.",
      acceptanceCriteria: ["Each finding should include evidence, confidence, impact, and next action."],
    });

    expect(hints.some((hint) => hint.includes("numbered list"))).toBe(true);
    expect(hints.some((hint) => hint.includes("findings table"))).toBe(true);
  });

  it("keeps evidence-producing command guidance in every investigation answer shape", () => {
    const hints = inferInvestigationAnswerShapeHints({
      objectivePrompt: "Analyze service behavior and explain confidence.",
      taskPrompt: "Run evidence-producing commands and interpret the output.",
      acceptanceCriteria: [],
    });

    expect(hints.some((hint) => hint.includes("scriptsRun"))).toBe(true);
  });
});
