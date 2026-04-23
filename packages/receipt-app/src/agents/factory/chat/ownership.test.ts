import { describe, expect, it } from "bun:test";

import {
  decideFactoryChatBoundObjectiveDispatch,
  decideFactoryChatAutoDispatch,
  decideFactoryChatAutoHandoff,
  extractFactoryChatUserRequest,
} from "./ownership";

const wrappedProblem = [
  "You are handling a Receipt app chat turn.",
  "Use the real Receipt supervisor runtime.",
  "When the request needs local inspection, shell commands, cloud inventory, AWS CLI, environment checks, or other machine-context work, prefer Factory dispatch through the Receipt objective runtime instead of answering from prior knowledge.",
  "Thread: test-thread",
  "",
  "User request:",
  "Run a deep read-only infrastructure and repo audit.",
].join("\n");

const wrappedGeneralKnowledgeProblem = [
  "You are handling a Receipt app chat turn.",
  "Use the real Receipt supervisor runtime.",
  "When the request needs local inspection, shell commands, cloud inventory, AWS CLI, environment checks, or other machine-context work, prefer Factory dispatch through the Receipt objective runtime instead of answering from prior knowledge.",
  "Thread: test-thread",
  "",
  "User request:",
  "What are the greatest mathematical conjectures still waiting to be proven?",
].join("\n");

const wrappedOperatorProblem = [
  "You are handling a Receipt app chat turn.",
  "Use the real Receipt supervisor runtime.",
  "When the request needs local inspection, shell commands, cloud inventory, AWS CLI, environment checks, or other machine-context work, prefer Factory dispatch through the Receipt objective runtime instead of answering from prior knowledge.",
  "Thread: test-thread",
  "",
  "User request:",
  "Create a competitor research report and a small demo website from it.",
].join("\n");

describe("Factory chat ownership routing", () => {
  it("extracts the app user request from the supervisor wrapper", () => {
    expect(extractFactoryChatUserRequest(wrappedProblem)).toBe("Run a deep read-only infrastructure and repo audit.");
  });

  it("uses the real user request as the auto-handoff goal", () => {
    const handoff = decideFactoryChatAutoHandoff({
      currentProfileId: "generalist",
      handoffTargets: ["infrastructure"],
      problem: wrappedProblem,
      responseStyle: "work",
      hasBoundObjective: false,
    });

    expect(handoff?.targetProfileId).toBe("infrastructure");
    expect(handoff?.goal).toBe("Run a deep read-only infrastructure and repo audit");
  });

  it("does not let supervisor AWS wording route general knowledge to infrastructure", () => {
    const handoff = decideFactoryChatAutoHandoff({
      currentProfileId: "generalist",
      handoffTargets: ["infrastructure"],
      problem: wrappedGeneralKnowledgeProblem,
      responseStyle: "work",
      hasBoundObjective: false,
    });

    expect(handoff).toBeUndefined();
  });

  it("routes broad hands-on artifact work to the operator profile", () => {
    const handoff = decideFactoryChatAutoHandoff({
      currentProfileId: "generalist",
      handoffTargets: ["operator", "software", "infrastructure", "qa"],
      problem: wrappedOperatorProblem,
      responseStyle: "work",
      hasBoundObjective: false,
    });

    expect(handoff?.targetProfileId).toBe("operator");
    expect(handoff?.goal).toBe("Create a competitor research report and a small demo website from it");
  });

  it("uses the real user request for infrastructure objective dispatch", () => {
    const dispatch = decideFactoryChatAutoDispatch({
      currentProfileId: "infrastructure",
      problem: [
        "User request:",
        "Run a deep read-only infrastructure and repo audit.",
        "",
        "Handoff context:",
        "Engineer handoff from generalist to infrastructure.",
      ].join("\n"),
      responseStyle: "work",
      hasBoundObjective: false,
    });

    expect(dispatch?.prompt).toBe("Run a deep read-only infrastructure and repo audit.");
  });

  it("does not auto-dispatch non-infrastructure work from the infrastructure profile", () => {
    const dispatch = decideFactoryChatAutoDispatch({
      currentProfileId: "infrastructure",
      problem: wrappedGeneralKnowledgeProblem,
      responseStyle: "work",
      hasBoundObjective: false,
    });

    expect(dispatch).toBeUndefined();
  });

  it("routes short wrapped follow-up work as a clean bound-objective note", () => {
    const problem = [
      "User request:",
      "investigate DNS",
      "",
      "Handoff context:",
      "No. `Run a deep read-only infrastructure audit` completed.",
      "Current state: completed.",
    ].join("\n");

    const dispatch = decideFactoryChatBoundObjectiveDispatch({
      problem: extractFactoryChatUserRequest(problem),
      responseStyle: "work",
      boundObjective: {
        status: "completed",
        title: "Run a deep read-only infrastructure audit",
        latestSummary: "Audit complete.",
      },
    });

    expect(dispatch).toMatchObject({
      action: "react",
      note: "investigate DNS",
    });
  });
});
