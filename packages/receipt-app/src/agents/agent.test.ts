import { describe, expect, it } from "bun:test";

import { __agentInternals } from "./agent";

describe("agent structured tool input normalization", () => {
  it("keeps valid JSON object strings", () => {
    expect(__agentInternals.normalizeStructuredToolInput(
      "codex.run",
      "{\"prompt\":\"inspect the repo\"}",
    )).toEqual({ prompt: "inspect the repo" });
  });

  it("accepts already-decoded object input", () => {
    expect(__agentInternals.normalizeStructuredToolInput(
      "factory.dispatch",
      { action: "create", prompt: "inspect the repo" },
    )).toEqual({ action: "create", prompt: "inspect the repo" });
  });

  it("treats plain codex.run text as the prompt", () => {
    expect(__agentInternals.normalizeStructuredToolInput(
      "codex.run",
      "Inspect the repository and report findings.",
    )).toEqual({ prompt: "Inspect the repository and report findings." });
  });

  it("repairs fenced JSON object strings", () => {
    expect(__agentInternals.normalizeStructuredToolInput(
      "factory.dispatch",
      "```json\n{\"action\":\"create\",\"prompt\":\"inspect\"}\n```",
    )).toEqual({ action: "create", prompt: "inspect" });
  });

  it("repairs common JavaScript-style object literals", () => {
    expect(__agentInternals.normalizeStructuredToolInput(
      "factory.dispatch",
      "{action: 'create', prompt: 'inspect',}",
    )).toEqual({ action: "create", prompt: "inspect" });
  });

  it("repairs double-encoded JSON object strings", () => {
    expect(__agentInternals.normalizeStructuredToolInput(
      "factory.dispatch",
      "\"{\\\"action\\\":\\\"create\\\",\\\"prompt\\\":\\\"inspect\\\"}\"",
    )).toEqual({ action: "create", prompt: "inspect" });
  });

  it("still rejects malformed JSON-looking tool input", () => {
    expect(() => __agentInternals.normalizeStructuredToolInput(
      "codex.run",
      "{\"prompt\":",
    )).toThrow("Model tool action input is not valid JSON");
  });
});
