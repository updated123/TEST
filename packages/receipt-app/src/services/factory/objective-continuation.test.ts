import { describe, expect, it } from "bun:test";

import {
  buildFactoryContinuationPrompt,
  buildFactoryInterventionGuidance,
} from "./objective-continuation";

describe("buildFactoryContinuationPrompt", () => {
  it("keeps the original objective as the source of truth for terminal follow-ups", () => {
    const prompt = buildFactoryContinuationPrompt({
      originalTitle: "Investigate authentication routes",
      originalPrompt: "Can you investigate all authentication routes and create a chart with method, path, handler, and total count?",
      followUpPrompt: "Doctor says rerun as a compact Markdown table and list exact evidence commands.",
    });

    expect(prompt).toContain("Original objective title:");
    expect(prompt).toContain("Investigate authentication routes");
    expect(prompt).toContain("method, path, handler, and total count");
    expect(prompt).toContain("Doctor says rerun as a compact Markdown table");
    expect(prompt).toContain("the follow-up note narrows or corrects it, not replaces it");
  });

  it("clips long prompts without dropping the continuation rules", () => {
    const prompt = buildFactoryContinuationPrompt({
      originalPrompt: `start ${"x".repeat(200)} end`,
      followUpPrompt: `note ${"y".repeat(200)} done`,
      maxOriginalChars: 80,
      maxFollowUpChars: 70,
    });

    expect(prompt).toContain("[...truncated for token budget...]");
    expect(prompt).toContain("Continuation rules:");
    expect(prompt).toContain("Preserve requested output shape");
  });
});

describe("buildFactoryInterventionGuidance", () => {
  it("enriches investigation steer notes with evidence and synthesis rules", () => {
    const guidance = buildFactoryInterventionGuidance({
      action: "steer",
      message: "Stop listing packet reads as proof; produce the auth route table from repo evidence only.",
      originalTitle: "Investigate auth routes",
      originalPrompt: "Create a chart of every auth route with method, path, handler, middleware, and evidence.",
      objectiveMode: "investigation",
    });

    expect(guidance).toContain("Steer intervention:");
    expect(guidance).toContain("Original objective title:");
    expect(guidance).toContain("not a replacement for the original objective");
    expect(guidance).toContain("Do not present packet");
    expect(guidance).toContain("stop exploring and synthesize");
  });

  it("enriches react notes without dropping the operator message", () => {
    const guidance = buildFactoryInterventionGuidance({
      action: "react",
      message: "Rerun with the missing table columns.",
      objectiveMode: "delivery",
    });

    expect(guidance).toContain("React intervention:");
    expect(guidance).toContain("Rerun with the missing table columns.");
    expect(guidance).toContain("Preserve the requested behavior");
  });
});
