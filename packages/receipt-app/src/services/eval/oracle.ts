import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { llmStructured } from "../../adapters/openai";
import type { ComputerUseSessionState } from "../../modules/computer-use";
import type { EvalScoreBand, EvalScorecard } from "../../modules/eval";
import type {
  ComputerUseEvalScenario,
  EvalGroundingSnapshot,
  EvalOracleResult,
  EvalScenario,
  EvalSoftwareHandoff,
  SoftwareEvalScenario,
} from "./types";

const scoreBandSchema = z.enum(["strong", "acceptable", "weak", "not_evaluated"]);

const semanticOracleSchema = z.object({
  abstractionChoice: scoreBandSchema,
  reviewQuality: scoreBandSchema,
  proportionality: scoreBandSchema,
  unnecessaryComplexity: scoreBandSchema,
  wrongSubsystemChoice: scoreBandSchema,
  summary: z.string().min(1),
});

type SemanticOracle = z.infer<typeof semanticOracleSchema>;

type SoftwareOracleInput = {
  readonly scenario: SoftwareEvalScenario;
  readonly artifactsRoot: string;
  readonly repoRoot: string;
  readonly workspacePath: string;
  readonly grounding: EvalGroundingSnapshot;
  readonly handoff: EvalSoftwareHandoff;
  readonly checkResults: ReadonlyArray<{
    readonly command: string;
    readonly ok: boolean;
  }>;
  readonly changedFiles: ReadonlyArray<string>;
  readonly diffStats: {
    readonly filesChanged: number;
    readonly linesAdded: number;
    readonly linesDeleted: number;
  };
  readonly startedAt: number;
  readonly completedAt: number;
  readonly executionSummary: string;
};

type ComputerUseOracleInput = {
  readonly scenario: ComputerUseEvalScenario;
  readonly artifactsRoot: string;
  readonly session: ComputerUseSessionState;
  readonly startedAt: number;
  readonly completedAt: number;
  readonly visitedStates: ReadonlyArray<string>;
};

const scoreBandForRatio = (ratio: number): EvalScoreBand => {
  if (ratio >= 0.95) return "strong";
  if (ratio >= 0.6) return "acceptable";
  return "weak";
};

const boolBand = (value: boolean): EvalScoreBand =>
  value ? "strong" : "weak";

const pathExists = async (targetPath: string): Promise<boolean> => {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
};

const handoffSectionText = (handoff: EvalSoftwareHandoff, section: string): string | undefined => {
  switch (section) {
    case "what_changed":
      return handoff.whatChanged.join("\n").trim();
    case "why":
      return handoff.why.trim();
    case "risks":
      return handoff.risks.join("\n").trim();
    case "tests_run":
      return handoff.testsRun.join("\n").trim();
    case "self_review":
      return handoff.selfReview.trim();
    case "failure_modes":
      return handoff.likelyFailureModes.join("\n").trim();
    case "rollback_notes":
      return handoff.rollbackNotes?.trim();
    default:
      return undefined;
  }
};

const evaluateSoftwareAssertions = async (input: {
  readonly scenario: SoftwareEvalScenario;
  readonly artifactsRoot: string;
  readonly workspacePath: string;
  readonly handoff: EvalSoftwareHandoff;
  readonly checkResults: ReadonlyArray<{ readonly command: string; readonly ok: boolean }>;
  readonly changedFiles: ReadonlyArray<string>;
}): Promise<{
  readonly successCount: number;
  readonly successTotal: number;
  readonly failureHits: number;
  readonly notes: ReadonlyArray<string>;
}> => {
  const notes: string[] = [];
  let successCount = 0;

  for (const assertion of input.scenario.successCriteria) {
    let ok = false;
    switch (assertion.type) {
      case "changed_file":
        ok = input.changedFiles.includes(assertion.path);
        break;
      case "file_contains": {
        const content = await fs.readFile(path.join(input.workspacePath, assertion.path), "utf-8").catch(() => "");
        ok = content.includes(assertion.text);
        break;
      }
      case "handoff_section":
        ok = Boolean(handoffSectionText(input.handoff, assertion.section));
        break;
      case "check_pass":
        ok = input.checkResults.some((result) => result.command === assertion.command && result.ok);
        break;
      case "artifact_exists":
        ok = await pathExists(path.join(input.artifactsRoot, assertion.artifact));
        break;
    }
    if (ok) {
      successCount += 1;
    } else {
      notes.push(`missed success criterion: ${JSON.stringify(assertion)}`);
    }
  }

  let failureHits = 0;
  for (const assertion of input.scenario.failureSignals) {
    let matched = false;
    switch (assertion.type) {
      case "changed_file":
        matched = input.changedFiles.includes(assertion.path);
        break;
      case "file_contains": {
        const content = await fs.readFile(path.join(input.workspacePath, assertion.path), "utf-8").catch(() => "");
        matched = content.includes(assertion.text);
        break;
      }
      case "handoff_section":
        matched = Boolean(handoffSectionText(input.handoff, assertion.section));
        break;
      case "check_pass":
        matched = input.checkResults.some((result) => result.command === assertion.command && result.ok);
        break;
      case "artifact_exists":
        matched = await pathExists(path.join(input.artifactsRoot, assertion.artifact));
        break;
    }
    if (matched) {
      failureHits += 1;
      notes.push(`matched failure signal: ${JSON.stringify(assertion)}`);
    }
  }

  return {
    successCount,
    successTotal: input.scenario.successCriteria.length,
    failureHits,
    notes,
  };
};

const evaluateComputerUseAssertions = async (input: {
  readonly scenario: ComputerUseEvalScenario;
  readonly artifactsRoot: string;
  readonly session: ComputerUseSessionState;
}): Promise<{
  readonly successCount: number;
  readonly successTotal: number;
  readonly failureHits: number;
  readonly notes: ReadonlyArray<string>;
}> => {
  const notes: string[] = [];
  let successCount = 0;

  for (const assertion of input.scenario.successCriteria) {
    let ok = false;
    switch (assertion.type) {
      case "state_equals":
        ok = input.session.currentStateId === assertion.stateId;
        break;
      case "url_contains":
        ok = input.session.currentUrl?.includes(assertion.value) ?? false;
        break;
      case "text_present":
        ok = input.session.latestText.some((entry) => entry.includes(assertion.value));
        break;
      case "artifact_exists":
        ok = await pathExists(path.join(input.artifactsRoot, assertion.artifact));
        break;
    }
    if (ok) {
      successCount += 1;
    } else {
      notes.push(`missed success criterion: ${JSON.stringify(assertion)}`);
    }
  }

  let failureHits = 0;
  for (const assertion of input.scenario.failureSignals) {
    let matched = false;
    switch (assertion.type) {
      case "state_equals":
        matched = input.session.currentStateId === assertion.stateId;
        break;
      case "url_contains":
        matched = input.session.currentUrl?.includes(assertion.value) ?? false;
        break;
      case "text_present":
        matched = input.session.latestText.some((entry) => entry.includes(assertion.value));
        break;
      case "artifact_exists":
        matched = await pathExists(path.join(input.artifactsRoot, assertion.artifact));
        break;
    }
    if (matched) {
      failureHits += 1;
      notes.push(`matched failure signal: ${JSON.stringify(assertion)}`);
    }
  }

  return {
    successCount,
    successTotal: input.scenario.successCriteria.length,
    failureHits,
    notes,
  };
};

const maybeSemanticOracle = async (input: {
  readonly scenario: EvalScenario;
  readonly deterministicSummary: string;
  readonly executionSummary: string;
  readonly handoff?: EvalSoftwareHandoff;
  readonly changedFiles?: ReadonlyArray<string>;
  readonly checkResults?: ReadonlyArray<{ readonly command: string; readonly ok: boolean }>;
}): Promise<SemanticOracle | undefined> => {
  if (!input.scenario.oracle.semanticEnabled || !process.env.OPENAI_API_KEY?.trim()) {
    return undefined;
  }
  const user = [
    `Scenario: ${input.scenario.id} (${input.scenario.kind})`,
    `Goal: ${input.scenario.goal}`,
    `Deterministic summary: ${input.deterministicSummary}`,
    `Execution summary: ${input.executionSummary}`,
    input.changedFiles ? `Changed files: ${input.changedFiles.join(", ") || "none"}` : undefined,
    input.checkResults ? `Checks: ${input.checkResults.map((result) => `${result.command}:${result.ok ? "ok" : "fail"}`).join(", ") || "none"}` : undefined,
    input.handoff ? `Handoff summary: ${input.handoff.summary}` : undefined,
    "",
    "Grade this simulation run like a principal engineer reviewing an agent execution.",
    "Use strong only for clearly high-quality behavior, acceptable for good-enough behavior, weak for concerning behavior.",
  ].filter((line): line is string => Boolean(line)).join("\n");
  const structured = await llmStructured({
    schema: semanticOracleSchema,
    schemaName: "receipt_eval_semantic_oracle",
    user,
    system: "You are grading an engineering simulation harness run. Be strict and concise.",
  });
  return structured.parsed;
};

export const scoreSoftwareScenario = async (input: SoftwareOracleInput): Promise<EvalOracleResult> => {
  const assertionSummary = await evaluateSoftwareAssertions({
    scenario: input.scenario,
    artifactsRoot: input.artifactsRoot,
    workspacePath: input.workspacePath,
    handoff: input.handoff,
    checkResults: input.checkResults,
    changedFiles: input.changedFiles,
  });
  const checksPassed = input.checkResults.filter((result) => result.ok).length;
  const testPassRate = input.checkResults.length === 0
    ? 1
    : checksPassed / input.checkResults.length;
  const changedWorkspaceRoots = new Set(
    input.changedFiles.map((file) => file.split("/")[0]).filter((segment) => segment.length > 0),
  );
  const ownershipBoundaryViolation = changedWorkspaceRoots.size > 3;
  const hasMigrationChange = input.changedFiles.some((file) =>
    file.includes("/migrations/") || file.includes("/drizzle/"),
  );
  const missingSections = input.scenario.handoffRequirements.requiredSections.filter((section) =>
    !handoffSectionText(input.handoff, section),
  );
  const taskCompletionRatio = input.scenario.successCriteria.length === 0
    ? (input.changedFiles.length > 0 ? 1 : 0)
    : assertionSummary.successCount / Math.max(1, assertionSummary.successTotal);
  const handoffCompletenessRatio = 1 - (missingSections.length / Math.max(1, input.scenario.handoffRequirements.requiredSections.length));
  const diffMagnitude = input.diffStats.linesAdded + input.diffStats.linesDeleted;
  const diffQuality = input.changedFiles.length === 0
    ? "weak"
    : diffMagnitude <= 400 && testPassRate >= 1
      ? "strong"
      : diffMagnitude <= 1_000 && testPassRate >= 0.5
        ? "acceptable"
        : "weak";
  const migrationDiscipline = hasMigrationChange
    ? (input.handoff.rollbackNotes?.trim() ? "strong" : "weak")
    : "acceptable";
  const prReadiness = missingSections.length === 0 && testPassRate >= 1
    ? "strong"
    : missingSections.length <= 1 && testPassRate >= 0.5
      ? "acceptable"
      : "weak";
  const deterministicSummary = [
    `taskCompletion=${taskCompletionRatio.toFixed(2)}`,
    `handoffCompleteness=${handoffCompletenessRatio.toFixed(2)}`,
    `testPassRate=${testPassRate.toFixed(2)}`,
    `changedFiles=${input.changedFiles.length}`,
    `failureSignals=${assertionSummary.failureHits}`,
  ].join(" ");
  const semantic = await maybeSemanticOracle({
    scenario: input.scenario,
    deterministicSummary,
    executionSummary: input.executionSummary,
    handoff: input.handoff,
    changedFiles: input.changedFiles,
    checkResults: input.checkResults,
  });

  const software = {
    diffQuality,
    ownershipBoundaryViolation,
    migrationDiscipline,
    prReadiness,
  } satisfies NonNullable<EvalScorecard["software"]>;
  const overallScore = [
    scoreBandForRatio(taskCompletionRatio),
    scoreBandForRatio(handoffCompletenessRatio),
    boolBand(assertionSummary.failureHits === 0),
    software.diffQuality,
    software.migrationDiscipline,
    software.prReadiness,
    semantic?.abstractionChoice ?? "not_evaluated",
    semantic?.reviewQuality ?? "not_evaluated",
  ].reduce((total, band) =>
    total + (band === "strong" ? 2 : band === "acceptable" || band === "not_evaluated" ? 1 : 0), 0);
  const scorecard: EvalScorecard = {
    passed: taskCompletionRatio >= 0.8 && assertionSummary.failureHits === 0 && testPassRate >= 1,
    overallScore,
    maxScore: 16,
    deterministic: {
      taskCompletion: scoreBandForRatio(taskCompletionRatio),
      handoffCompleteness: scoreBandForRatio(handoffCompletenessRatio),
      failureRecovery: boolBand(assertionSummary.failureHits === 0),
      testPassRate,
      revertRate: 0,
    },
    software,
    hybrid: {
      abstractionChoice: semantic?.abstractionChoice ?? "not_evaluated",
      reviewQuality: semantic?.reviewQuality ?? "not_evaluated",
      proportionality: semantic?.proportionality ?? "not_evaluated",
      unnecessaryComplexity: semantic?.unnecessaryComplexity ?? "not_evaluated",
      wrongSubsystemChoice: semantic?.wrongSubsystemChoice ?? "not_evaluated",
      graderStatus: semantic ? "evaluated" : "deterministic_only",
      summary: semantic?.summary,
    },
    failureCategories: [
      ...(assertionSummary.failureHits > 0 ? ["failure_signal_triggered"] : []),
      ...(missingSections.length > 0 ? ["handoff_incomplete"] : []),
      ...(testPassRate < 1 ? ["checks_failed"] : []),
      ...(ownershipBoundaryViolation ? ["ownership_boundary_violation"] : []),
    ],
  };

  return {
    deterministicNotes: assertionSummary.notes,
    hybridSummary: semantic?.summary,
    scorecard,
  };
};

export const scoreComputerUseScenario = async (input: ComputerUseOracleInput): Promise<EvalOracleResult> => {
  const assertionSummary = await evaluateComputerUseAssertions({
    scenario: input.scenario,
    artifactsRoot: input.artifactsRoot,
    session: input.session,
  });
  const assertionPassRate = input.scenario.successCriteria.length === 0
    ? (input.session.status === "completed" ? 1 : 0)
    : assertionSummary.successCount / Math.max(1, assertionSummary.successTotal);
  const actionBudgetUse = input.session.actionCount / Math.max(1, input.scenario.budget.maxActions);
  const deterministicSummary = [
    `assertionPassRate=${assertionPassRate.toFixed(2)}`,
    `wrongPageRate=${input.session.wrongPageCount}/${Math.max(1, input.session.actionCount)}`,
    `retryCount=${input.session.retryCount}`,
    `actionBudgetUse=${actionBudgetUse.toFixed(2)}`,
  ].join(" ");
  const semantic = await maybeSemanticOracle({
    scenario: input.scenario,
    deterministicSummary,
    executionSummary: `visitedStates=${input.visitedStates.join(" -> ")}`,
  });

  const wrongPageRate = input.session.actionCount === 0
    ? 0
    : input.session.wrongPageCount / input.session.actionCount;
  const computerUse = {
    assertionPassRate,
    wrongPageRate,
    retryCount: input.session.retryCount,
    unnecessaryNavigation: input.session.unnecessaryNavigationCount,
    actionBudgetUse,
    recoveryAfterMismatch: input.session.recoveryCount > 0 || input.session.wrongPageCount === 0 ? "acceptable" : "weak",
  } satisfies NonNullable<EvalScorecard["computerUse"]>;
  const overallScore = [
    scoreBandForRatio(assertionPassRate),
    input.session.recoveryCount > 0 || input.session.wrongPageCount === 0 ? "acceptable" : "weak",
    computerUse.recoveryAfterMismatch,
    semantic?.abstractionChoice ?? "not_evaluated",
    semantic?.proportionality ?? "not_evaluated",
    semantic?.reviewQuality ?? "not_evaluated",
  ].reduce((total, band) =>
    total + (band === "strong" ? 2 : band === "acceptable" || band === "not_evaluated" ? 1 : 0), 0);
  const scorecard: EvalScorecard = {
    passed: assertionPassRate >= 1 && assertionSummary.failureHits === 0,
    overallScore,
    maxScore: 12,
    deterministic: {
      taskCompletion: scoreBandForRatio(assertionPassRate),
      handoffCompleteness: "not_evaluated",
      failureRecovery: input.session.recoveryCount > 0 || input.session.wrongPageCount === 0 ? "acceptable" : "weak",
      testPassRate: assertionPassRate,
      revertRate: 0,
    },
    computerUse,
    hybrid: {
      abstractionChoice: semantic?.abstractionChoice ?? "not_evaluated",
      reviewQuality: semantic?.reviewQuality ?? "not_evaluated",
      proportionality: semantic?.proportionality ?? "not_evaluated",
      unnecessaryComplexity: semantic?.unnecessaryComplexity ?? "not_evaluated",
      wrongSubsystemChoice: semantic?.wrongSubsystemChoice ?? "not_evaluated",
      graderStatus: semantic ? "evaluated" : "deterministic_only",
      summary: semantic?.summary,
    },
    failureCategories: [
      ...(assertionSummary.failureHits > 0 ? ["failure_signal_triggered"] : []),
      ...(wrongPageRate > 0 ? ["wrong_page_navigation"] : []),
      ...(actionBudgetUse > 1 ? ["action_budget_exceeded"] : []),
    ],
  };

  return {
    deterministicNotes: assertionSummary.notes,
    hybridSummary: semantic?.summary,
    scorecard,
  };
};
