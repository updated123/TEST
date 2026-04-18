export type ComputerUseActionKind =
  | "click"
  | "type"
  | "navigate"
  | "wait";

export type ComputerUseAction = {
  readonly kind: ComputerUseActionKind;
  readonly target?: string;
  readonly text?: string;
  readonly url?: string;
  readonly reasoning?: string;
};

export type ComputerUseTransition = {
  readonly action: ComputerUseAction;
  readonly toStateId: string;
  readonly summary?: string;
};

export type ComputerUseSnapshot = {
  readonly stateId: string;
  readonly url?: string;
  readonly text: ReadonlyArray<string>;
  readonly elements: ReadonlyArray<{
    readonly id: string;
    readonly role?: string;
    readonly text?: string;
    readonly selector?: string;
  }>;
  readonly screenshotPath?: string;
};

export type ComputerUseEvent =
  | {
      readonly type: "computer_use.session.started";
      readonly scenarioId: string;
      readonly runId: string;
      readonly sessionId: string;
      readonly startedAt: number;
      readonly startStateId: string;
      readonly maxActions: number;
    }
  | {
      readonly type: "computer_use.snapshot.captured";
      readonly sessionId: string;
      readonly stateId: string;
      readonly url?: string;
      readonly text: ReadonlyArray<string>;
      readonly elementCount: number;
      readonly screenshotPath?: string;
      readonly capturedAt: number;
    }
  | {
      readonly type: "computer_use.action.planned";
      readonly sessionId: string;
      readonly actionIndex: number;
      readonly action: ComputerUseAction;
      readonly plannedAt: number;
    }
  | {
      readonly type: "computer_use.action.executed";
      readonly sessionId: string;
      readonly actionIndex: number;
      readonly action: ComputerUseAction;
      readonly fromStateId: string;
      readonly toStateId: string;
      readonly matched: boolean;
      readonly summary?: string;
      readonly executedAt: number;
    }
  | {
      readonly type: "computer_use.assertion.checked";
      readonly sessionId: string;
      readonly label: string;
      readonly ok: boolean;
      readonly detail?: string;
      readonly checkedAt: number;
    }
  | {
      readonly type: "computer_use.session.completed";
      readonly sessionId: string;
      readonly status: "completed" | "failed";
      readonly completedAt: number;
      readonly finalStateId: string;
      readonly actionCount: number;
      readonly wrongPageCount: number;
      readonly retryCount: number;
      readonly unnecessaryNavigationCount: number;
      readonly recoveryCount: number;
    };

export type ComputerUseSessionState = {
  readonly scenarioId?: string;
  readonly runId?: string;
  readonly sessionId?: string;
  readonly status: "idle" | "running" | "completed" | "failed";
  readonly startedAt?: number;
  readonly completedAt?: number;
  readonly currentStateId?: string;
  readonly currentUrl?: string;
  readonly latestText: ReadonlyArray<string>;
  readonly latestScreenshotPath?: string;
  readonly actionCount: number;
  readonly wrongPageCount: number;
  readonly retryCount: number;
  readonly unnecessaryNavigationCount: number;
  readonly recoveryCount: number;
  readonly assertions: ReadonlyArray<{
    readonly label: string;
    readonly ok: boolean;
    readonly detail?: string;
    readonly checkedAt: number;
  }>;
};

export const initialComputerUseSessionState: ComputerUseSessionState = {
  status: "idle",
  latestText: [],
  actionCount: 0,
  wrongPageCount: 0,
  retryCount: 0,
  unnecessaryNavigationCount: 0,
  recoveryCount: 0,
  assertions: [],
};

export const reduceComputerUseSession = (
  state: ComputerUseSessionState,
  event: ComputerUseEvent,
): ComputerUseSessionState => {
  switch (event.type) {
    case "computer_use.session.started":
      return {
        ...state,
        scenarioId: event.scenarioId,
        runId: event.runId,
        sessionId: event.sessionId,
        status: "running",
        startedAt: event.startedAt,
        currentStateId: event.startStateId,
      };
    case "computer_use.snapshot.captured":
      return {
        ...state,
        currentStateId: event.stateId,
        currentUrl: event.url,
        latestText: event.text,
        latestScreenshotPath: event.screenshotPath,
      };
    case "computer_use.action.planned":
      return {
        ...state,
        actionCount: Math.max(state.actionCount, event.actionIndex + 1),
      };
    case "computer_use.action.executed":
      return {
        ...state,
        currentStateId: event.toStateId,
        actionCount: Math.max(state.actionCount, event.actionIndex + 1),
      };
    case "computer_use.assertion.checked":
      return {
        ...state,
        assertions: [
          ...state.assertions,
          {
            label: event.label,
            ok: event.ok,
            detail: event.detail,
            checkedAt: event.checkedAt,
          },
        ],
      };
    case "computer_use.session.completed":
      return {
        ...state,
        status: event.status,
        completedAt: event.completedAt,
        currentStateId: event.finalStateId,
        actionCount: event.actionCount,
        wrongPageCount: event.wrongPageCount,
        retryCount: event.retryCount,
        unnecessaryNavigationCount: event.unnecessaryNavigationCount,
        recoveryCount: event.recoveryCount,
      };
    default:
      return state;
  }
};
