import type {
  CodexRunControl,
  CodexRunInput,
  CodexRunResult,
} from "../../adapters/codex-executor";
import type {
  FactoryCheckResult,
  FactoryComputerLeaseRecord,
  FactoryExecutionPath,
} from "../../modules/factory";
import { createLimaExecutionBackend } from "./lima";

export type FactoryExecutionBackend = {
  readonly path: FactoryExecutionPath;
  readonly runTaskCodex: (
    input: CodexRunInput,
    control?: CodexRunControl,
  ) => Promise<CodexRunResult>;
  readonly runChecks: (input: {
    readonly commands: ReadonlyArray<string>;
    readonly workspacePath: string;
  }) => Promise<ReadonlyArray<FactoryCheckResult>>;
  readonly runPublishCodex: (
    input: CodexRunInput,
    control?: CodexRunControl,
  ) => Promise<CodexRunResult>;
};

export const createLocalExecutionBackend = (input: {
  readonly runCodex: (
    codexInput: CodexRunInput,
    control?: CodexRunControl,
  ) => Promise<CodexRunResult>;
  readonly runChecks: (
    commands: ReadonlyArray<string>,
    workspacePath: string,
  ) => Promise<ReadonlyArray<FactoryCheckResult>>;
}): FactoryExecutionBackend => ({
  path: "local",
  runTaskCodex: (codexInput, control) => input.runCodex(codexInput, control),
  runChecks: ({ commands, workspacePath }) =>
    input.runChecks(commands, workspacePath),
  runPublishCodex: (codexInput, control) =>
    input.runCodex(codexInput, control),
});

export const createComputerExecutionBackend = (input: {
  readonly objectiveId: string;
  readonly currentLease?: FactoryComputerLeaseRecord;
  readonly onLeaseUpdated: (lease: {
    readonly computerId: string;
    readonly machineId?: string;
    readonly remoteWorkspaceRoot?: string;
    readonly capabilitySnapshot?: Readonly<
      Record<string, string | number | boolean | null>
    >;
    readonly templateVersion?: string;
    readonly acquiredAt: number;
    readonly reconstructedAt?: number;
    readonly reconstructionCount?: number;
  }) => Promise<void>;
  readonly localRunCodex: (
    codexInput: CodexRunInput,
    control?: CodexRunControl,
  ) => Promise<CodexRunResult>;
  readonly repoRoot?: string;
}): FactoryExecutionBackend => {
  return createLimaExecutionBackend({
    objectiveId: input.objectiveId,
    currentLease: input.currentLease,
    onLeaseUpdated: input.onLeaseUpdated,
    localRunCodex: input.localRunCodex,
    repoRoot: input.repoRoot,
  });
};

export const resolveFactoryExecutionBackend = (input: {
  readonly executionPath: FactoryExecutionPath;
  readonly local: FactoryExecutionBackend;
  readonly objectiveId?: string;
  readonly currentLease?: FactoryComputerLeaseRecord;
  readonly onLeaseUpdated?: (lease: {
    readonly computerId: string;
    readonly machineId?: string;
    readonly remoteWorkspaceRoot?: string;
    readonly capabilitySnapshot?: Readonly<
      Record<string, string | number | boolean | null>
    >;
    readonly templateVersion?: string;
    readonly acquiredAt: number;
    readonly reconstructedAt?: number;
    readonly reconstructionCount?: number;
  }) => Promise<void>;
  readonly repoRoot?: string;
}): FactoryExecutionBackend => {
  if (input.executionPath === "computer") {
    return createComputerExecutionBackend({
      objectiveId: input.objectiveId ?? "objective",
      currentLease: input.currentLease,
      onLeaseUpdated: input.onLeaseUpdated ?? (async () => undefined),
      localRunCodex: (codexInput, control) =>
        input.local.runTaskCodex(codexInput, control),
      repoRoot: input.repoRoot,
    });
  }
  return input.local;
};
