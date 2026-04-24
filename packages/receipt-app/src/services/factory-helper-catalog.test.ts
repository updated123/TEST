import { describe, expect, it } from "bun:test";

import {
  loadFactoryHelperContext,
  renderFactoryHelperPromptSection,
} from "./factory-helper-catalog";

describe("Factory helper catalog guidance", () => {
  it("selects code-backed CloudWatch analysis for non-trivial log investigations", async () => {
    const context = await loadFactoryHelperContext({
      profileRoot: process.cwd(),
      provider: "aws",
      objectivePrompt: "Analyze CloudWatch logs across log groups for failure patterns, counts, time windows, and confidence.",
      taskPrompt: "Write or run bounded analysis, preserve scriptsRun, and interpret the output.",
      domain: "infrastructure",
    });

    expect(context?.selectedHelpers.map((helper) => helper.id)).toContain("aws_cloudwatch_log_analysis");
  });

  it("tells workers to write or extend helper code for sophisticated analysis", async () => {
    const context = await loadFactoryHelperContext({
      profileRoot: process.cwd(),
      provider: "aws",
      objectivePrompt: "Investigate AWS evidence with grouping, counts, and correlation.",
      taskPrompt: "Return a precise evidence-backed answer.",
      domain: "infrastructure",
    });

    const rendered = renderFactoryHelperPromptSection(context).join("\n");

    expect(rendered).toContain("create a small checked-in helper");
    expect(rendered).toContain("grouping, counts, joins");
    expect(rendered).toContain("interpret the output");
  });
});
