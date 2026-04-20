export type EvalScenarioKind =
  | "software_task"
  | "computer_use";

export type EvalScoreBand =
  | "strong"
  | "acceptable"
  | "weak"
  | "not_evaluated";

export type EvalHandoffSection =
  | "what_changed"
  | "why"
  | "risks"
  | "tests_run"
  | "self_review"
  | "failure_modes"
  | "rollback_notes";

export type EvalScorecard = {
  readonly passed: boolean;
  readonly overallScore: number;
  readonly maxScore: number;
  readonly deterministic: {
    readonly taskCompletion: EvalScoreBand;
    readonly handoffCompleteness: EvalScoreBand;
    readonly failureRecovery: EvalScoreBand;
    readonly testPassRate: number;
    readonly revertRate: number;
  };
  readonly software?: {
    readonly diffQuality: EvalScoreBand;
    readonly ownershipBoundaryViolation: boolean;
    readonly migrationDiscipline: EvalScoreBand;
    readonly prReadiness: EvalScoreBand;
  };
  readonly computerUse?: {
    readonly assertionPassRate: number;
    readonly wrongPageRate: number;
    readonly retryCount: number;
    readonly unnecessaryNavigation: number;
    readonly actionBudgetUse: number;
    readonly recoveryAfterMismatch: EvalScoreBand;
  };
  readonly hybrid: {
    readonly abstractionChoice: EvalScoreBand;
    readonly reviewQuality: EvalScoreBand;
    readonly proportionality: EvalScoreBand;
    readonly unnecessaryComplexity: EvalScoreBand;
    readonly wrongSubsystemChoice: EvalScoreBand;
    readonly graderStatus: "deterministic_only" | "evaluated";
    readonly summary?: string;
  };
  readonly failureCategories: ReadonlyArray<string>;
};

export type EvalRunEvent =
  | {
      readonly type: "eval.scenario.registered";
      readonly scenarioId: string;
      readonly kind: EvalScenarioKind;
      readonly scenarioPath: string;
      readonly registeredAt: number;
    }
  | {
      readonly type: "eval.run.started";
      readonly runId: string;
      readonly scenarioId: string;
      readonly kind: EvalScenarioKind;
      readonly repoRoot?: string;
      readonly workspacePath?: string;
      readonly computerUseSessionId?: string;
      readonly artifactsRoot: string;
      readonly startedAt: number;
    }
  | {
      readonly type: "eval.run.seeded";
      readonly runId: string;
      readonly summary: string;
      readonly seededAt: number;
    }
  | {
      readonly type: "eval.grounding.snapshot";
      readonly runId: string;
      readonly groundingPath: string;
      readonly missing: ReadonlyArray<string>;
      readonly capturedAt: number;
    }
  | {
      readonly type: "eval.oracle.checked";
      readonly runId: string;
      readonly oraclePath: string;
      readonly checkedAt: number;
    }
  | {
      readonly type: "eval.score.computed";
      readonly runId: string;
      readonly scorecard: EvalScorecard;
      readonly scoredAt: number;
    }
  | {
      readonly type: "eval.handoff.recorded";
      readonly runId: string;
      readonly handoffPath: string;
      readonly missingSections: ReadonlyArray<EvalHandoffSection>;
      readonly recordedAt: number;
    }
  | {
      readonly type: "eval.run.completed";
      readonly runId: string;
      readonly status: "completed" | "failed";
      readonly completedAt: number;
      readonly reportPath: string;
      readonly summary: string;
    };

export type EvalRunState = {
  readonly runId?: string;
  readonly scenarioId?: string;
  readonly kind?: EvalScenarioKind;
  readonly scenarioPath?: string;
  readonly repoRoot?: string;
  readonly workspacePath?: string;
  readonly computerUseSessionId?: string;
  readonly artifactsRoot?: string;
  readonly startedAt?: number;
  readonly completedAt?: number;
  readonly status: "idle" | "running" | "completed" | "failed";
  readonly seedSummary?: string;
  readonly groundingPath?: string;
  readonly missingGrounding: ReadonlyArray<string>;
  readonly oraclePath?: string;
  readonly handoffPath?: string;
  readonly missingSections: ReadonlyArray<EvalHandoffSection>;
  readonly reportPath?: string;
  readonly summary?: string;
  readonly scorecard?: EvalScorecard;
};

export const initialEvalRunState: EvalRunState = {
  status: "idle",
  missingGrounding: [],
  missingSections: [],
};

export const reduceEvalRun = (
  state: EvalRunState,
  event: EvalRunEvent,
): EvalRunState => {
  switch (event.type) {
    case "eval.scenario.registered":
      return {
        ...state,
        scenarioId: event.scenarioId,
        kind: event.kind,
        scenarioPath: event.scenarioPath,
      };
    case "eval.run.started":
      return {
        ...state,
        runId: event.runId,
        scenarioId: event.scenarioId,
        kind: event.kind,
        repoRoot: event.repoRoot,
        workspacePath: event.workspacePath,
        computerUseSessionId: event.computerUseSessionId,
        artifactsRoot: event.artifactsRoot,
        startedAt: event.startedAt,
        status: "running",
      };
    case "eval.run.seeded":
      return {
        ...state,
        seedSummary: event.summary,
      };
    case "eval.grounding.snapshot":
      return {
        ...state,
        groundingPath: event.groundingPath,
        missingGrounding: event.missing,
      };
    case "eval.oracle.checked":
      return {
        ...state,
        oraclePath: event.oraclePath,
      };
    case "eval.score.computed":
      return {
        ...state,
        scorecard: event.scorecard,
      };
    case "eval.handoff.recorded":
      return {
        ...state,
        handoffPath: event.handoffPath,
        missingSections: event.missingSections,
      };
    case "eval.run.completed":
      return {
        ...state,
        status: event.status,
        completedAt: event.completedAt,
        reportPath: event.reportPath,
        summary: event.summary,
      };
    default:
      return state;
  }
};
